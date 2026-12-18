/**
 * Tests for the feature availability resolver (N1 foundation).
 *
 * Contract under test:
 *   available(feature) = adminEnabled(feature) AND required integrations healthy
 * Slice 1: no health probes yet, so availability == the admin toggle backed by
 * the SystemSettings column named in the registry.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../../utils/db";
import {
    getSystemSettings,
    invalidateSystemSettingsCache,
} from "../../utils/systemSettings";
import {
    getFeatureAvailability,
    isFeatureEnabled,
    setFeatureEnabled,
} from "../resolver";

jest.mock("../../utils/db", () => ({
    prisma: {
        systemSettings: {
            updateMany: jest.fn(),
            create: jest.fn(),
        },
    },
}));

jest.mock("../../utils/systemSettings", () => ({
    getSystemSettings: jest.fn(),
    invalidateSystemSettingsCache: jest.fn(),
}));

jest.mock("../../utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const mockedGetSystemSettings = getSystemSettings as jest.MockedFunction<
    typeof getSystemSettings
>;
const mockedUpdateMany = prisma.systemSettings.updateMany as jest.MockedFunction<
    typeof prisma.systemSettings.updateMany
>;
const mockedCreate = prisma.systemSettings.create as jest.MockedFunction<
    typeof prisma.systemSettings.create
>;

beforeEach(() => {
    jest.clearAllMocks();
    mockedGetSystemSettings.mockResolvedValue(null as never);
    mockedUpdateMany.mockResolvedValue({ count: 1 } as never);
    mockedCreate.mockResolvedValue({} as never);
});

describe("getFeatureAvailability", () => {
    it("reflects the admin toggle from each feature's settings column", async () => {
        mockedGetSystemSettings.mockResolvedValue({
            audiobookshelfEnabled: true,
            podcastsEnabled: false,
        } as never);

        await expect(getFeatureAvailability()).resolves.toEqual({
            audiobooks: true,
            podcasts: false,
        });
    });

    it("falls back to registry defaults when no settings row exists", async () => {
        mockedGetSystemSettings.mockResolvedValue(null as never);

        await expect(getFeatureAvailability()).resolves.toEqual({
            audiobooks: false, // registry default
            podcasts: true, // registry default
        });
    });

    it("falls back to registry defaults for missing or non-boolean columns", async () => {
        mockedGetSystemSettings.mockResolvedValue({
            podcastsEnabled: "yes", // wrong type — should not be trusted
        } as never);

        await expect(getFeatureAvailability()).resolves.toEqual({
            audiobooks: false,
            podcasts: true,
        });
    });
});

describe("isFeatureEnabled", () => {
    it("delegates to the resolved availability map", async () => {
        mockedGetSystemSettings.mockResolvedValue({
            audiobookshelfEnabled: false,
            podcastsEnabled: true,
        } as never);

        await expect(isFeatureEnabled("audiobooks")).resolves.toBe(false);
        await expect(isFeatureEnabled("podcasts")).resolves.toBe(true);
    });
});

describe("setFeatureEnabled", () => {
    it("writes the feature's settings column and invalidates the cache", async () => {
        await setFeatureEnabled("podcasts", false);

        expect(mockedUpdateMany).toHaveBeenCalledWith({
            where: { id: "default" },
            data: { podcastsEnabled: false },
        });
        expect(invalidateSystemSettingsCache).toHaveBeenCalledTimes(1);
        expect(mockedCreate).not.toHaveBeenCalled();
    });

    it("creates the settings row when none exists yet", async () => {
        mockedUpdateMany.mockResolvedValue({ count: 0 } as never);

        await setFeatureEnabled("audiobooks", true);

        expect(mockedUpdateMany).toHaveBeenCalledWith({
            where: { id: "default" },
            data: { audiobookshelfEnabled: true },
        });
        expect(mockedCreate).toHaveBeenCalledWith({
            data: { id: "default", audiobookshelfEnabled: true },
        });
        expect(invalidateSystemSettingsCache).toHaveBeenCalledTimes(1);
    });

    it("recovers from a P2002 create race by retrying the update", async () => {
        mockedUpdateMany.mockRejectedValueOnce(
            new Prisma.PrismaClientKnownRequestError("unique constraint", {
                code: "P2002",
                clientVersion: "test",
            })
        );
        mockedUpdateMany.mockResolvedValue({ count: 1 } as never);

        await setFeatureEnabled("podcasts", true);

        expect(mockedUpdateMany).toHaveBeenCalledTimes(2);
        expect(invalidateSystemSettingsCache).toHaveBeenCalledTimes(1);
    });

    it("rethrows non-P2002 errors", async () => {
        const boom = new Error("db down");
        mockedUpdateMany.mockRejectedValue(boom);

        await expect(setFeatureEnabled("podcasts", true)).rejects.toBe(boom);
        expect(invalidateSystemSettingsCache).not.toHaveBeenCalled();
    });

    it("throws for unregistered feature ids", async () => {
        await expect(
            setFeatureEnabled("not-a-feature" as never, true)
        ).rejects.toThrow(/Unknown feature/);
        expect(mockedUpdateMany).not.toHaveBeenCalled();
    });
});