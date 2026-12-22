/**
 * G3: settings audit trail.
 *
 * Diffs the row that is about to be persisted against the stored
 * SystemSettings row and records who changed what. Secret fields are recorded
 * presence-only ("set"/"unset") — values never leave the server, matching the
 * write-only secret convention the GET /system-settings handler enforces.
 *
 * Audit writes are best-effort: a failure to record must never fail a settings
 * save (same pattern as the .env sidecar writes in routes/systemSettings.ts).
 */
import { prisma } from "../utils/db";
import { logger } from "../utils/logger";

/**
 * Settings fields whose values are encrypted at rest. The audit trail records
 * these presence-only; keep in sync with the encryption loop in the
 * POST /system-settings handler.
 */
export const SECRET_SETTINGS_FIELDS: readonly string[] = [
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
];

export interface SettingsChangeEntry {
    field: string;
    oldValue: string | null;
    newValue: string | null;
}

const DEFAULT_MAX_VALUE_LENGTH = 500;

function isPresent(value: unknown): boolean {
    return value !== undefined && value !== null && value !== "";
}

function toStored(value: unknown, maxLength: number): string | null {
    if (!isPresent(value)) return null;
    const s = typeof value === "string" ? value : String(value);
    return s.length > maxLength ? `${s.slice(0, maxLength)}…` : s;
}

/**
 * Pure diff of the incoming settings payload against the stored row.
 *
 * - Only fields present in `after` are considered (the route deletes
 *   unprovided secrets before persisting, so absence means "keep existing").
 * - Secret fields produce presence-only entries ("set"/"unset"); their values
 *   are never logged.
 * - Non-secret values are stringified and truncated to `maxValueLength`.
 * - `before === null` models a first-ever save: every provided field is a
 *   change with a null previous value.
 */
export function diffSettingsChanges(
    before: Record<string, unknown> | null | undefined,
    after: Record<string, unknown>,
    secretFields: ReadonlyArray<string> = SECRET_SETTINGS_FIELDS,
    options?: { maxValueLength?: number }
): SettingsChangeEntry[] {
    const secrets = new Set(secretFields);
    const maxLength = options?.maxValueLength ?? DEFAULT_MAX_VALUE_LENGTH;
    const entries: SettingsChangeEntry[] = [];

    for (const [field, nextValue] of Object.entries(after)) {
        const prevValue = before
            ? (before as Record<string, unknown>)[field]
            : undefined;

        if (secrets.has(field)) {
            const wasSet = isPresent(prevValue);
            const isSet = isPresent(nextValue);
            if (wasSet !== isSet || (isSet && String(prevValue) !== String(nextValue))) {
                entries.push({
                    field,
                    oldValue: wasSet ? "set" : "unset",
                    newValue: isSet ? "set" : "unset",
                });
            }
            continue;
        }

        const prevStored = toStored(prevValue, maxLength);
        const nextStored = toStored(nextValue, maxLength);
        if (prevStored !== nextStored) {
            entries.push({ field, oldValue: prevStored, newValue: nextStored });
        }
    }

    return entries;
}

/**
 * Best-effort append of diffed entries to the change log. Returns the number
 * of entries written (0 on failure — the audit trail must never break a save).
 */
export async function recordSettingsChanges(
    entries: SettingsChangeEntry[],
    actor: string
): Promise<number> {
    if (entries.length === 0) return 0;
    try {
        await prisma.settingsChangeLog.createMany({
            data: entries.map((entry) => ({
                field: entry.field,
                oldValue: entry.oldValue,
                newValue: entry.newValue,
                actor,
            })),
        });
        return entries.length;
    } catch (error) {
        logger.warn("[settingsAudit] Failed to record settings change log:", error);
        return 0;
    }
}