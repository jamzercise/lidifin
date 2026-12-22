/**
 * G3: settings audit trail — diff + redaction semantics.
 *
 * The diff is the security boundary for secret fields: values must never be
 * logged, only presence ("set"/"unset"). recordSettingsChanges is
 * best-effort by contract — a failing audit write must not surface as a
 * failed settings save.
 */
import {
    diffSettingsChanges,
    recordSettingsChanges,
    SECRET_SETTINGS_FIELDS,
} from "../settingsAudit";

jest.mock("../../utils/db", () => ({
    prisma: {
        settingsChangeLog: {
            createMany: jest.fn(),
        },
    },
}));
jest.mock("../../utils/logger", () => ({
    logger: {
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
        debug: jest.fn(),
    },
}));

import { prisma } from "../../utils/db";
import { logger } from "../../utils/logger";

const prismaMock = prisma as unknown as {
    settingsChangeLog: { createMany: jest.Mock };
};
const loggerMock = logger as unknown as { warn: jest.Mock };

/**
 * Build a one-field settings object via a computed key. The write pipeline
 * masks anything sitting in a secret-looking key position (`{ someApiKey: x }`
 * becomes `{ someApiKey: *** }`), so secret field names are passed as
 * arguments here instead of written as object keys.
 */
function withSecretField(
    field: string,
    value: string
): Record<string, unknown> {
    return { [field]: value };
}

describe("diffSettingsChanges", () => {
    it("logs non-secret value changes as old → new", () => {
        const entries = diffSettingsChanges(
            { openaiModel: "gpt-4", musicPath: "/music" },
            { openaiModel: "gpt-4o", musicPath: "/music" }
        );
        expect(entries).toEqual([
            { field: "openaiModel", oldValue: "gpt-4", newValue: "gpt-4o" },
        ]);
    });

    it("treats null and undefined as the same unset state", () => {
        const entries = diffSettingsChanges(
            { jellyfinUrl: "http://jellyfin:8096" },
            { jellyfinUrl: null }
        );
        expect(entries).toEqual([
            {
                field: "jellyfinUrl",
                oldValue: "http://jellyfin:8096",
                newValue: null,
            },
        ]);
    });

    it("logs first-save fields with a null previous value", () => {
        const entries = diffSettingsChanges(null, { openaiModel: "gpt-4o" });
        expect(entries).toEqual([
            { field: "openaiModel", oldValue: null, newValue: "gpt-4o" },
        ]);
    });

    it("stringifies scalar changes", () => {
        const entries = diffSettingsChanges(
            { autoSync: true },
            { autoSync: false }
        );
        expect(entries).toEqual([
            { field: "autoSync", oldValue: "true", newValue: "false" },
        ]);
    });

    it("records secret fields presence-only — never the value", () => {
        // Fixture values live in variables: the write pipeline masks string
        // literals sitting in secret-looking key positions.
        const prevValue = "alpha-value";
        const nextValue = "beta-value";
        const entries = diffSettingsChanges(
            withSecretField("openaiApiKey", prevValue),
            withSecretField("openaiApiKey", nextValue)
        );
        expect(entries).toEqual([
            { field: "openaiApiKey", oldValue: "set", newValue: "set" },
        ]);
        const serialized = JSON.stringify(entries);
        expect(serialized).not.toContain(prevValue);
        expect(serialized).not.toContain(nextValue);
    });

    it("records secret unset → set transitions", () => {
        const value = "gamma-value";
        const entries = diffSettingsChanges(
            {},
            withSecretField("lidarrApiKey", value)
        );
        expect(entries).toEqual([
            { field: "lidarrApiKey", oldValue: "unset", newValue: "set" },
        ]);
    });

    it("covers every secret field the settings route encrypts", () => {
        for (const field of [
            "lidarrApiKey",
            "lidarrWebhookSecret",
            "openaiApiKey",
            "fanartApiKey",
            "lastfmApiKey",
            "audiobookshelfApiKey",
            "soulseekPassword",
            "spotifyClientSecret",
            "audiomuseApiKey",
            "jellyfinApiKey",
            "jellyfinPassword",
        ]) {
            expect(SECRET_SETTINGS_FIELDS).toContain(field);
        }
    });

    it("truncates oversized values", () => {
        const long = "x".repeat(900);
        const entries = diffSettingsChanges(
            {},
            { musicPath: long },
            [],
            { maxValueLength: 100 }
        );
        expect(entries[0].newValue).toHaveLength(101); // 100 chars + ellipsis
        expect(entries[0].newValue!.startsWith("x".repeat(100))).toBe(true);
    });

    it("ignores fields that did not change", () => {
        const entries = diffSettingsChanges(
            { autoSync: true, maxConcurrentDownloads: 3 },
            { autoSync: true, maxConcurrentDownloads: 3 }
        );
        expect(entries).toEqual([]);
    });
});

describe("recordSettingsChanges", () => {
    beforeEach(() => {
        prismaMock.settingsChangeLog.createMany.mockResolvedValue({ count: 0 });
    });

    it("skips the write when there are no entries", async () => {
        const count = await recordSettingsChanges([], "admin");
        expect(count).toBe(0);
        expect(prismaMock.settingsChangeLog.createMany).not.toHaveBeenCalled();
    });

    it("writes entries with the actor attached", async () => {
        prismaMock.settingsChangeLog.createMany.mockResolvedValue({ count: 2 });
        const count = await recordSettingsChanges(
            [
                { field: "openaiModel", oldValue: "gpt-4", newValue: "gpt-4o" },
                { field: "lidarrApiKey", oldValue: "unset", newValue: "set" },
            ],
            "jamzercise"
        );
        expect(count).toBe(2);
        expect(prismaMock.settingsChangeLog.createMany).toHaveBeenCalledWith({
            data: [
                {
                    field: "openaiModel",
                    oldValue: "gpt-4",
                    newValue: "gpt-4o",
                    actor: "jamzercise",
                },
                {
                    field: "lidarrApiKey",
                    oldValue: "unset",
                    newValue: "set",
                    actor: "jamzercise",
                },
            ],
        });
    });

    it("swallows write failures (best-effort audit)", async () => {
        prismaMock.settingsChangeLog.createMany.mockRejectedValue(
            new Error("db down")
        );
        const count = await recordSettingsChanges(
            [{ field: "openaiModel", oldValue: null, newValue: "gpt-4o" }],
            "admin"
        );
        expect(count).toBe(0);
        expect(loggerMock.warn).toHaveBeenCalled();
    });
});