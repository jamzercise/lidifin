import { describe, expect, it } from "vitest";
import {
    formatSyncedAgo,
    isFeedStale,
    DEFAULT_REFRESH_INTERVAL_SECONDS,
} from "./podcastFreshness";

const NOW = new Date("2026-12-21T12:00:00Z").getTime();
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();

describe("formatSyncedAgo", () => {
    it("labels a missing/invalid timestamp as Never synced", () => {
        expect(formatSyncedAgo(null, NOW)).toBe("Never synced");
        expect(formatSyncedAgo(undefined, NOW)).toBe("Never synced");
        expect(formatSyncedAgo("not-a-date", NOW)).toBe("Never synced");
    });

    it("formats relative ages", () => {
        expect(formatSyncedAgo(iso(30_000), NOW)).toBe("Just now");
        expect(formatSyncedAgo(iso(5 * 60_000), NOW)).toBe("5m ago");
        expect(formatSyncedAgo(iso(3 * 3_600_000), NOW)).toBe("3h ago");
        expect(formatSyncedAgo(iso(2 * 86_400_000), NOW)).toBe("2d ago");
    });

    it("accepts Date instances and clamps future timestamps", () => {
        expect(formatSyncedAgo(new Date(NOW - 60_000), NOW)).toBe("1m ago");
        expect(formatSyncedAgo(iso(-50_000), NOW)).toBe("Just now");
    });
});

describe("isFeedStale", () => {
    it("never flags feeds with autoRefresh disabled", () => {
        expect(
            isFeedStale(
                { lastRefreshed: iso(999 * 3_600_000), refreshInterval: 60, autoRefresh: false },
                NOW,
            ),
        ).toBe(false);
    });

    it("flags never-refreshed feeds", () => {
        expect(isFeedStale({ lastRefreshed: null, refreshInterval: 3600, autoRefresh: true }, NOW)).toBe(true);
    });

    it("uses the per-feed interval, not a global hour", () => {
        expect(
            isFeedStale({ lastRefreshed: iso(31 * 60_000), refreshInterval: 30 * 60, autoRefresh: true }, NOW),
        ).toBe(true);
        expect(
            isFeedStale({ lastRefreshed: iso(31 * 60_000), refreshInterval: 2 * 3600, autoRefresh: true }, NOW),
        ).toBe(false);
    });

    it("falls back to the default interval for invalid values", () => {
        for (const bad of [0, -5, null, undefined]) {
            expect(
                isFeedStale({ lastRefreshed: iso(59 * 60_000 + 59_000), refreshInterval: bad as number | null | undefined, autoRefresh: true }, NOW),
            ).toBe(false);
            expect(
                isFeedStale({ lastRefreshed: iso(60 * 60_000), refreshInterval: bad as number | null | undefined, autoRefresh: true }, NOW),
            ).toBe(true);
        }
        expect(DEFAULT_REFRESH_INTERVAL_SECONDS).toBe(3600);
    });

    it("flags invalid timestamps as stale", () => {
        expect(
            isFeedStale({ lastRefreshed: "not-a-date", refreshInterval: 3600, autoRefresh: true }, NOW),
        ).toBe(true);
    });
});