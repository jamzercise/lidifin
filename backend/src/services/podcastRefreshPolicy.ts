/**
 * Podcast feed refresh policy — pure decision logic for which feeds are stale.
 *
 * The Podcast table carries per-feed refresh settings (`autoRefresh`,
 * `refreshInterval` in seconds, `lastRefreshed`). Before the G2 slice these
 * columns were dead: the enrichment worker used a single hardcoded 1-hour
 * threshold for every feed. This module makes the per-feed settings real and
 * keeps the decision testable in isolation from Prisma and the worker loop.
 */

export const DEFAULT_REFRESH_INTERVAL_SECONDS = 3600;

export interface PodcastRefreshPolicyInput {
    lastRefreshed: Date | string | null;
    /** Per-feed refresh interval in seconds (Podcast.refreshInterval). */
    refreshInterval: number | null;
    autoRefresh: boolean;
}

/**
 * Returns true when a feed should be refreshed now.
 *
 * - `autoRefresh=false` → never auto-refreshes (manual refresh is unaffected).
 * - Invalid/missing interval falls back to {@link DEFAULT_REFRESH_INTERVAL_SECONDS}.
 * - A feed that has never been refreshed (`lastRefreshed` null/invalid) is stale.
 */
export function podcastNeedsRefresh(
    input: PodcastRefreshPolicyInput,
    nowMs: number = Date.now(),
): boolean {
    if (!input.autoRefresh) return false;

    const intervalSeconds =
        input.refreshInterval !== null &&
        input.refreshInterval !== undefined &&
        input.refreshInterval > 0
            ? input.refreshInterval
            : DEFAULT_REFRESH_INTERVAL_SECONDS;

    if (!input.lastRefreshed) return true;

    const last =
        input.lastRefreshed instanceof Date
            ? input.lastRefreshed.getTime()
            : new Date(input.lastRefreshed).getTime();
    if (Number.isNaN(last)) return true;

    return nowMs - last >= intervalSeconds * 1000;
}