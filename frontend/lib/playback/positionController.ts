/**
 * PositionController — owns listening-position persistence for all content
 * kinds (music tracks, podcast episodes, audiobooks).
 *
 * Pure logic: every external effect (API calls, storage, timers) is injected,
 * so the controller is fully unit-testable without a DOM.
 */

export type ContentKind = "music" | "podcast" | "audiobook";

export interface PositionRecord {
    kind: ContentKind;
    entityId: string;
    /** Playback position in milliseconds. */
    positionMs: number;
    /** Total duration in milliseconds (0 when unknown). */
    durationMs: number;
    /** True once playback reached the end. */
    finished: boolean;
}

export interface PositionStorage {
    get(key: string): string | null;
    set(key: string, value: string): void;
    remove(key: string): void;
}

export interface PositionControllerDeps {
    /** Server persistence. Rejects on network/auth failure. */
    save: (record: PositionRecord) => Promise<void>;
    /** Server-side resume lookup. Resolves null when nothing is stored. */
    load: (kind: ContentKind, entityId: string) => Promise<number | null>;
    /** Local mirror used as offline fallback. */
    storage: PositionStorage;
    /** Throttle window for playback ticks. Defaults to 5000ms. */
    throttleMs?: number;
    /** Scheduler hooks; default to real setTimeout/clearTimeout. */
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (handle: unknown) => void;
}

const STORAGE_KEY_PREFIX = "lidifin_position_";

function storageKey(kind: ContentKind, entityId: string): string {
    return `${STORAGE_KEY_PREFIX}${kind}:${entityId}`;
}

export class PositionController {
    private deps: PositionControllerDeps;
    private throttleMs: number;
    private setTimer: (fn: () => void, ms: number) => unknown;
    private clearTimer: (handle: unknown) => void;

    private latest: PositionRecord | null = null;
    private saveTimer: unknown = null;
    private lastSavedKey: string | null = null;

    constructor(deps: PositionControllerDeps) {
        this.deps = deps;
        this.throttleMs = deps.throttleMs ?? 5000;
        this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
        this.clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    }

    /**
     * Called by the engine on every position update while playing.
     * Persists at most once per throttle window, always the latest position.
     */
    tick(record: PositionRecord): void {
        this.latest = record;
        this.mirrorToLocal(record);
        if (this.saveTimer !== null) return;
        this.saveTimer = this.setTimer(() => {
            this.saveTimer = null;
            this.persistLatest();
        }, this.throttleMs);
    }

    /**
     * Server-authoritative resume position in ms. The local mirror is
     * consulted only when the server lookup fails or has no record.
     */
    async resume(kind: ContentKind, entityId: string): Promise<number> {
        try {
            const serverPos = await this.deps.load(kind, entityId);
            if (serverPos !== null && serverPos !== undefined) {
                return serverPos;
            }
        } catch {
            // Fall through to the local mirror (offline / auth failure).
        }
        const local = this.readLocal(kind, entityId);
        return local ?? 0;
    }

    private mirrorToLocal(record: PositionRecord): void {
        try {
            this.deps.storage.set(storageKey(record.kind, record.entityId), String(record.positionMs));
        } catch {
            // Storage unavailable (private mode / quota) — server remains the source.
        }
    }

    private readLocal(kind: ContentKind, entityId: string): number | null {
        try {
            const raw = this.deps.storage.get(storageKey(kind, entityId));
            if (raw === null) return null;
            const ms = Number(raw);
            return Number.isFinite(ms) && ms >= 0 ? ms : null;
        } catch {
            return null;
        }
    }

    /**
     * Immediate, unthrottled save. Call on pause, seek, track end,
     * visibilitychange→hidden, and pagehide. Dedupes against the last
     * successfully-saved state so repeated flushes don't spam the server.
     */
    flush(): void {
        if (this.saveTimer !== null) {
            this.clearTimer(this.saveTimer);
            this.saveTimer = null;
        }
        this.persistLatest();
    }

    private persistLatest(): void {
        const record = this.latest;
        if (!record) return;
        const key = `${record.kind}:${record.entityId}:${record.positionMs}:${record.finished}`;
        if (key === this.lastSavedKey) return;
        this.lastSavedKey = key;
        this.deps.save(record).catch(() => {
            // Server save failed — reset the dedupe key so the next
            // tick/flush retries instead of skipping forever.
            this.lastSavedKey = null;
        });
    }
}