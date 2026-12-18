import { ApiClient } from "./client";

/**
 * Feature registry wire types (mirrors backend/src/features/registry.ts).
 *
 * Deliberately separate from capability detection in
 * frontend/lib/features-context.tsx (musicCNN / vibeEmbeddings) — see locked
 * decision #4 in docs/roadmap-brainstorm.md: the toggle registry and the
 * capability context are distinct concepts and must not be overloaded.
 */
export type FeatureId = "audiobooks" | "podcasts";

export type FeatureAvailability = Record<FeatureId, boolean>;

declare module "./client" {
    interface ApiClient {
        /** Resolved availability of every registered feature (N1). */
        getFeatureAvailability(): Promise<FeatureAvailability>;
        /** Admin-only: enable/disable registered features (N1 settings surface). */
        updateFeatureToggles(toggles: Partial<FeatureAvailability>): Promise<FeatureAvailability>;
    }
}

ApiClient.prototype.getFeatureAvailability = async function (
    this: ApiClient
): Promise<FeatureAvailability> {
    const res = await this.request<{ features: FeatureAvailability }>("/features");
    return res.features;
};

ApiClient.prototype.updateFeatureToggles = async function (
    this: ApiClient,
    toggles: Partial<FeatureAvailability>
): Promise<FeatureAvailability> {
    const res = await this.request<{ features: FeatureAvailability }>("/features", {
        method: "PATCH",
        body: JSON.stringify(toggles),
    });
    return res.features;
};