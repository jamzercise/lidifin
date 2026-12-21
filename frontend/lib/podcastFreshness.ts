/**
 * Podcast feed freshness display helpers — pure functions with unit tests.
 *
 * Mirrors the semantics of the backend's `podcastRefreshPolicy` so the UI
 * can label feeds ("Synced 5m ago", stale indicator) consistently with the
 * server-side auto-refresh decision.
 */

export const DEFAULT_REFRESH_INTERVAL_SECONDS = 3600;

export interface FeedFreshnessInput {
    lastRefreshed: string | Date | null | undefined;
    /** Per-feed refresh interval in seconds (Podcast.refreshInterval). */
    refreshInterval: number | null | undefined;
    autoRefresh: boolean;
}

/** Human-readable "last synced" label: Just now / 5m ago / 3h ago / 2d ago. */
export function formatSyncedAgo(
    lastRefreshed: string | Date | null | undefined,
    nowMs: number = Date.now(),
): string {
    if (!lastRefreshed) return "Never synced";
    const last =
        lastRefreshed instanceof Date
            ? lastRefreshed.getTime()
            : new Date(lastRefreshed).getTime();
    if (Number.isNaN(last)) return "Never synced";

    const diff = Math.max(0, nowMs - last);
    if (diff < 60_000) return "Just now";
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
    return `${Math.floor(diff / 86_400_000)}d ago`;
}

/**
 * True when a feed has exceeded its own refresh interval (stale indicator).
 * Feeds with `autoRefresh=false` are never flagged — they only update on
 * manual refresh, so "stale" would be misleading.
 */
export function isFeedStale(
    input: FeedFreshnessInput,
    nowMs: number = Date.now(),
): boolean {
    if (!input.autoRefresh) return false;
    if (!input.lastRefreshed) return true;

    const last =
        input.lastRefreshed instanceof Date
            ? input.lastRefreshed.getTime()
            : new Date(input.lastRefreshed).getTime();
    if (Number.isNaN(last)) return true;

    const interval =
        input.refreshInterval !== null &&
        input.refreshInterval !== undefined &&
        input.refreshInterval > 0
            ? input.refreshInterval
            : DEFAULT_REFRESH_INTERVAL_SECONDS;

    return nowMs - last >= interval * 1000;
}