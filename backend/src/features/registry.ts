/**
 * Feature / integration registry — the single source of truth for which
 * user-facing features exist and which external integrations back them.
 *
 * Architecture (see docs/roadmap-brainstorm.md, "Holistic approach for
 * N1–N3"):
 *   - Features are what admins toggle (N1) and what the UI shows/hides.
 *   - Integrations are external services (N3 monitors their health).
 *   - `features/resolver.ts` is the ONLY place that turns these definitions
 *     into availability; consumers (nav, pages, player, route guards) must
 *     not read raw settings columns directly.
 *
 * Adding a feature = add a FeatureDefinition here (plus its settings column
 * via migration if it needs a new toggle). The /api/features surface and the
 * resolver pick it up automatically.
 */

export type FeatureId = "audiobooks" | "podcasts";

export type IntegrationId =
    | "audiobookshelf"
    | "jellyfin"
    | "lidarr"
    | "soulseek"
    | "audiomuse"
    | "spotify"
    | "lastfm";

export interface IntegrationDefinition {
    id: IntegrationId;
    label: string;
}

export interface FeatureDefinition {
    id: FeatureId;
    label: string;
    description: string;
    /** SystemSettings column backing the admin toggle for this feature. */
    settingsColumn: "audiobookshelfEnabled" | "podcastsEnabled";
    /** Value used when no settings row exists yet. */
    defaultValue: boolean;
    /**
     * Integrations this feature requires. Declared now so the dependency
     * graph is complete; enforcement lands with N3 (integration health).
     */
    requires: IntegrationId[];
}

export const FEATURES: readonly FeatureDefinition[] = [
    {
        id: "audiobooks",
        label: "Audiobooks",
        description: "Browse and play audiobooks (served by Audiobookshelf).",
        settingsColumn: "audiobookshelfEnabled",
        defaultValue: false,
        requires: ["audiobookshelf"],
    },
    {
        id: "podcasts",
        label: "Podcasts",
        description: "Subscribe to and play podcast episodes.",
        settingsColumn: "podcastsEnabled",
        defaultValue: true,
        requires: [],
    },
];

export const INTEGRATIONS: readonly IntegrationDefinition[] = [
    { id: "audiobookshelf", label: "Audiobookshelf" },
    { id: "jellyfin", label: "Jellyfin" },
    { id: "lidarr", label: "Lidarr" },
    { id: "soulseek", label: "Soulseek" },
    { id: "audiomuse", label: "AudioMuse-AI" },
    { id: "spotify", label: "Spotify" },
    { id: "lastfm", label: "Last.fm" },
];

const featureById = new Map<string, FeatureDefinition>(
    FEATURES.map((feature) => [feature.id, feature])
);

export function getFeatureDefinition(
    id: string
): FeatureDefinition | undefined {
    return featureById.get(id);
}

export function isRegisteredFeature(id: string): id is FeatureId {
    return featureById.has(id);
}

const integrationById = new Map<string, IntegrationDefinition>(
    INTEGRATIONS.map((integration) => [integration.id, integration])
);

export function isRegisteredIntegration(id: string): id is IntegrationId {
    return integrationById.has(id);
}