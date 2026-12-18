/**
 * Integration health probes + in-memory status cache (N3 / Slice 3).
 *
 * Every registered integration gets a probe that validates it against the
 * STORED settings only — probes are system-initiated and never accept
 * request-body credentials (that stays on the explicit test routes in
 * routes/systemSettings.ts, which handle the write-only secret pattern).
 *
 * Probe semantics per integration:
 *   - audiobookshelf / lidarr / audiomuse: real network probe with the
 *     stored URL/credentials (reachability + credential validity).
 *   - spotify: client-credentials token exchange against accounts.spotify.com
 *     (same check the test-spotify route performs).
 *   - lastfm: a real artist.getinfo call with the stored API key.
 *   - jellyfin: delegates to services/jellyfin.testJellyfinConnection.
 *   - soulseek: live-session check (soulseekService.isConnected()). We never
 *     log in from a background probe, so we don't disturb an active session
 *     or hammer the network with stored credentials.
 *
 * State semantics (feature availability fails OPEN):
 *   - "unconfigured": integration not set up (disabled / missing URL or
 *     credentials). The resolver treats it as healthy so an unconfigured
 *     integration never silently hides a feature the admin enabled — the
 *     diagnostics card surfaces it instead.
 *   - "unknown": never probed yet. Treated as healthy (same reasoning).
 *   - "unhealthy": last probe failed. Features that require this integration
 *     become unavailable (resolver contract: available = enabled AND healthy).
 *   - "healthy": last probe succeeded.
 *
 * Probing is lazy and bounded: probeStaleIntegrations() refreshes entries
 * older than PROBE_TTL_MS (fire-and-forget, deduped per integration), and
 * admins can force a probe via POST /api/features/integrations/:id/test.
 * State is in-memory only — a restart resets everything to "unknown", which
 * fails open by design.
 */

import axios from "axios";
import { getSystemSettings } from "../utils/systemSettings";
import { logger } from "../utils/logger";
import {
    INTEGRATIONS,
    IntegrationId,
    isRegisteredIntegration,
} from "./registry";
import { testJellyfinConnection } from "../services/jellyfin";

export type IntegrationState =
    | "unknown"
    | "healthy"
    | "unhealthy"
    | "unconfigured";

export interface IntegrationStatus {
    id: IntegrationId;
    label: string;
    state: IntegrationState;
    /** Epoch ms of the last completed probe; null when never probed. */
    checkedAtMs: number | null;
    /** Error text from the last failed probe; null otherwise. */
    lastError: string | null;
}

interface ProbeResult {
    state: Exclude<IntegrationState, "unknown">;
    error?: string | null;
}

type Probe = () => Promise<ProbeResult>;

const PROBE_TIMEOUT_MS = 5000;
const PROBE_TTL_MS = 60_000;

/** Short, single-line error text suitable for the diagnostics card. */
function errorText(error: unknown): string {
    const err = error as {
        response?: { status?: number; data?: unknown };
        message?: string;
        code?: string;
    };
    if (err?.response) {
        const status = err.response.status;
        const data = err.response.data;
        let detail = "";
        if (typeof data === "string") {
            detail = data;
        } else if (data && typeof data === "object") {
            const record = data as Record<string, unknown>;
            detail = String(record.message ?? record.error ?? "");
        }
        detail = detail.slice(0, 120);
        return `HTTP ${status}${detail ? `: ${detail}` : ""}`;
    }
    if (err?.message) return String(err.message).slice(0, 200);
    if (err?.code) return String(err.code);
    return "Probe failed";
}

function trimTrailingSlash(url: string): string {
    return url.replace(/\/+$/, "");
}

const PROBES: Record<IntegrationId, Probe> = {
    audiobookshelf: async () => {
        const settings = await getSystemSettings();
        const url = settings?.audiobookshelfUrl?.trim();
        if (!settings?.audiobookshelfEnabled || !url) {
            return { state: "unconfigured" };
        }
        try {
            await axios.get(`${trimTrailingSlash(url)}/api/libraries`, {
                headers: settings.audiobookshelfApiKey
                    ? { Authorization: `Bearer ${settings.audiobookshelfApiKey}` }
                    : undefined,
                timeout: PROBE_TIMEOUT_MS,
            });
            return { state: "healthy" };
        } catch (error) {
            return { state: "unhealthy", error: errorText(error) };
        }
    },

    jellyfin: async () => {
        const settings = await getSystemSettings();
        const url = settings?.jellyfinUrl?.trim();
        if (!settings?.jellyfinEnabled || !url) {
            return { state: "unconfigured" };
        }
        const result = await testJellyfinConnection(
            url,
            settings.jellyfinApiKey ?? ""
        );
        return result.ok
            ? { state: "healthy" }
            : { state: "unhealthy", error: result.error ?? "Connection failed" };
    },

    lidarr: async () => {
        const settings = await getSystemSettings();
        const url = settings?.lidarrUrl?.trim();
        if (!settings?.lidarrEnabled || !url || !settings.lidarrApiKey) {
            return { state: "unconfigured" };
        }
        try {
            await axios.get(`${trimTrailingSlash(url)}/api/v1/system/status`, {
                headers: { "X-Api-Key": settings.lidarrApiKey },
                timeout: PROBE_TIMEOUT_MS,
            });
            return { state: "healthy" };
        } catch (error) {
            return { state: "unhealthy", error: errorText(error) };
        }
    },

    soulseek: async () => {
        const settings = await getSystemSettings();
        if (!settings?.soulseekUsername || !settings?.soulseekPassword) {
            return { state: "unconfigured" };
        }
        // Lazy import: the SoulseekService constructor starts a cleanup timer,
        // so the module is only loaded when a probe actually needs it (keeps
        // the import graph — and jest worker teardown — light for every other
        // consumer of the resolver).
        const { soulseekService } = await import("../services/soulseek");
        return soulseekService.isConnected()
            ? { state: "healthy" }
            : {
                  state: "unhealthy",
                  error: "No active Soulseek session",
              };
    },

    audiomuse: async () => {
        const settings = await getSystemSettings();
        const url = settings?.audiomuseUrl?.trim();
        if (!settings?.audiomuseEnabled || !url) {
            return { state: "unconfigured" };
        }
        try {
            await axios.get(`${trimTrailingSlash(url)}/`, {
                timeout: PROBE_TIMEOUT_MS,
            });
            return { state: "healthy" };
        } catch (error) {
            return { state: "unhealthy", error: errorText(error) };
        }
    },

    spotify: async () => {
        const settings = await getSystemSettings();
        const clientId = settings?.spotifyClientId?.trim();
        const clientSecret = settings?.spotifyClientSecret?.trim();
        if (!clientId || !clientSecret) {
            return { state: "unconfigured" };
        }
        try {
            const basic = Buffer.from(
                `${clientId}:${clientSecret}`
            ).toString("base64");
            const response = await axios.post(
                "https://accounts.spotify.com/api/token",
                "grant_type=client_credentials",
                {
                    headers: {
                        "Content-Type": "application/x-www-form-urlencoded",
                        Authorization: `Basic ${basic}`,
                    },
                    timeout: PROBE_TIMEOUT_MS,
                }
            );
            return response.data?.access_token
                ? { state: "healthy" }
                : {
                      state: "unhealthy",
                      error: "Token endpoint returned no access_token",
                  };
        } catch (error) {
            return { state: "unhealthy", error: errorText(error) };
        }
    },

    lastfm: async () => {
        const settings = await getSystemSettings();
        const apiKey = settings?.lastfmApiKey?.trim();
        if (!apiKey) {
            return { state: "unconfigured" };
        }
        try {
            const response = await axios.get("https://ws.audioscrobbler.com/2.0/", {
                params: {
                    method: "artist.getinfo",
                    artist: "Beatles",
                    api_key: apiKey,
                    format: "json",
                },
                timeout: PROBE_TIMEOUT_MS,
            });
            const apiError = (response.data as { error?: unknown })?.error;
            return apiError
                ? { state: "unhealthy", error: `Last.fm API error ${apiError}` }
                : { state: "healthy" };
        } catch (error) {
            return { state: "unhealthy", error: errorText(error) };
        }
    },
};

const statuses = new Map<IntegrationId, IntegrationStatus>();
const inFlight = new Map<IntegrationId, Promise<ProbeResult>>();

function labelFor(id: IntegrationId): string {
    return INTEGRATIONS.find((integration) => integration.id === id)?.label ?? id;
}

function snapshot(id: IntegrationId): IntegrationStatus {
    return (
        statuses.get(id) ?? {
            id,
            label: labelFor(id),
            state: "unknown" as IntegrationState,
            checkedAtMs: null,
            lastError: null,
        }
    );
}

function record(id: IntegrationId, result: ProbeResult): void {
    statuses.set(id, {
        id,
        label: labelFor(id),
        state: result.state,
        checkedAtMs: Date.now(),
        lastError: result.state === "unhealthy" ? result.error ?? "Probe failed" : null,
    });
}

/** Deduped probe execution: concurrent calls for one integration share one probe. */
function runProbe(id: IntegrationId): Promise<ProbeResult> {
    const existing = inFlight.get(id);
    if (existing) return existing;

    const promise = (async () => {
        try {
            return await PROBES[id]();
        } finally {
            inFlight.delete(id);
        }
    })();
    inFlight.set(id, promise);
    return promise;
}

/** Current cached status of one integration (never throws). */
export function getIntegrationStatus(id: IntegrationId): IntegrationStatus {
    return { ...snapshot(id) };
}

/** Cached statuses for every registered integration, in registry order. */
export function getAllIntegrationStatuses(): IntegrationStatus[] {
    return INTEGRATIONS.map((integration) =>
        getIntegrationStatus(integration.id)
    );
}

/** Run a probe now and cache the result (admin "Test" button). */
export async function probeIntegration(
    id: IntegrationId
): Promise<IntegrationStatus> {
    if (!isRegisteredIntegration(id)) {
        throw new Error(`Unknown integration: ${id}`);
    }
    const result = await runProbe(id);
    record(id, result);
    logger.debug(
        `[INTEGRATION-HEALTH] ${id}: ${result.state}${result.error ? ` (${result.error})` : ""}`
    );
    return snapshot(id);
}

/**
 * Refresh entries that were never probed or whose cached status is older than
 * the TTL. Fire-and-forget: returns a promise that settles when all stale
 * probes finish, but callers on the request path should not await it (the
 * response reflects the cache as of now; fresher results land on the next
 * read). Deduped per integration via runProbe.
 */
export function probeStaleIntegrations(): Promise<void> {
    const now = Date.now();
    const pending = INTEGRATIONS.map(async ({ id }) => {
        const current = statuses.get(id);
        const stale =
            !current ||
            current.state === "unknown" ||
            (current.checkedAtMs !== null &&
                now - current.checkedAtMs > PROBE_TTL_MS);
        if (!stale) return;
        try {
            const result = await runProbe(id);
            record(id, result);
        } catch (error) {
            // A probe that throws outside its own try/catch is a bug in the
            // probe itself; never let it break the request path.
            logger.warn(`[INTEGRATION-HEALTH] stale probe for ${id} threw`, error);
        }
    });
    return Promise.allSettled(pending).then(() => undefined);
}

/**
 * Resolver contract input: an integration is "healthy" unless its last probe
 * explicitly failed. unknown/unconfigured fail OPEN so availability never
 * regresses below the admin toggle until a probe proves otherwise.
 */
export function integrationHealthy(id: IntegrationId): boolean {
    return snapshot(id).state !== "unhealthy";
}

/** Test hook: drop all cached statuses (in-memory state is per-process). */
export function resetIntegrationHealth(): void {
    statuses.clear();
    inFlight.clear();
}