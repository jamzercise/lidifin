import {
    podcastNeedsRefresh,
    DEFAULT_REFRESH_INTERVAL_SECONDS,
} from "../podcastRefreshPolicy";

const NOW = new Date("2026-12-21T12:00:00Z").getTime();
const ago = (ms: number) => new Date(NOW - ms);

describe("podcastNeedsRefresh", () => {
    it("never auto-refreshes when autoRefresh is false", () => {
        expect(
            podcastNeedsRefresh(
                { lastRefreshed: ago(999 * 60 * 60 * 1000), refreshInterval: 60, autoRefresh: false },
                NOW,
            ),
        ).toBe(false);
    });

    it("marks a never-refreshed feed stale", () => {
        expect(
            podcastNeedsRefresh({ lastRefreshed: null, refreshInterval: 3600, autoRefresh: true }, NOW),
        ).toBe(true);
    });

    it("marks an invalid lastRefreshed stale", () => {
        expect(
            podcastNeedsRefresh(
                { lastRefreshed: "not-a-date" as unknown as Date, refreshInterval: 3600, autoRefresh: true },
                NOW,
            ),
        ).toBe(true);
    });

    it("uses the per-feed refreshInterval (seconds), not a global hour", () => {
        // 30-minute interval, refreshed 31 minutes ago → stale
        expect(
            podcastNeedsRefresh(
                { lastRefreshed: ago(31 * 60 * 1000), refreshInterval: 30 * 60, autoRefresh: true },
                NOW,
            ),
        ).toBe(true);
        // 2-hour interval, refreshed 31 minutes ago → fresh
        expect(
            podcastNeedsRefresh(
                { lastRefreshed: ago(31 * 60 * 1000), refreshInterval: 2 * 3600, autoRefresh: true },
                NOW,
            ),
        ).toBe(false);
    });

    it("falls back to the default interval for invalid values", () => {
        for (const bad of [0, -5, null, undefined]) {
            // refreshed 59m59s ago → fresh under the 1h default
            expect(
                podcastNeedsRefresh(
                    { lastRefreshed: ago(59 * 60 * 1000 + 59_000), refreshInterval: bad as number | null, autoRefresh: true },
                    NOW,
                ),
            ).toBe(false);
            // refreshed 1h0m0s ago → stale under the 1h default
            expect(
                podcastNeedsRefresh(
                    { lastRefreshed: ago(60 * 60 * 1000), refreshInterval: bad as number | null, autoRefresh: true },
                    NOW,
                ),
            ).toBe(true);
        }
        expect(DEFAULT_REFRESH_INTERVAL_SECONDS).toBe(3600);
    });

    it("treats exactly one interval elapsed as stale (boundary)", () => {
        expect(
            podcastNeedsRefresh(
                { lastRefreshed: ago(3600 * 1000), refreshInterval: 3600, autoRefresh: true },
                NOW,
            ),
        ).toBe(true);
        expect(
            podcastNeedsRefresh(
                { lastRefreshed: ago(3600 * 1000 - 1), refreshInterval: 3600, autoRefresh: true },
                NOW,
            ),
        ).toBe(false);
    });

    it("accepts string timestamps (Prisma serialisation)", () => {
        expect(
            podcastNeedsRefresh(
                { lastRefreshed: ago(2 * 3600 * 1000).toISOString(), refreshInterval: 3600, autoRefresh: true },
                NOW,
            ),
        ).toBe(true);
    });
});