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

export type IntegrationId =
    | "audiobookshelf"
    | "jellyfin"
    | "lidarr"
    | "soulseek"
    | "audiomuse"
    | "spotify"
    | "lastfm";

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

declare module "./client" {
    interface ApiClient {
        /** Resolved availability of every registered feature (N1). */
        getFeatureAvailability(): Promise<FeatureAvailability>;
        /** Admin-only: enable/disable registered features (N1 settings surface). */
        updateFeatureToggles(toggles: Partial<FeatureAvailability>): Promise<FeatureAvailability>;
        /** Admin-only: cached health state per registered integration (N3). */
        getIntegrationStatuses(): Promise<IntegrationStatus[]>;
        /** Admin-only: run a health probe for one integration now (N3). */
        testIntegration(id: IntegrationId): Promise<IntegrationStatus>;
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

ApiClient.prototype.getIntegrationStatuses = async function (
    this: ApiClient
): Promise<IntegrationStatus[]> {
    const res = await this.request<{ integrations: IntegrationStatus[] }>(
        "/features/integrations"
    );
    return res.integrations;
};

ApiClient.prototype.testIntegration = async function (
    this: ApiClient,
    id: IntegrationId
): Promise<IntegrationStatus> {
    const res = await this.request<{ integration: IntegrationStatus }>(
        `/features/integrations/${id}/test`,
        { method: "POST" }
    );
    return res.integration;
};