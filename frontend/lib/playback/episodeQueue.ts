/**
 * Pure podcast episode-queue decision logic (N2 completion slice).
 *
 * The queue-advance decisions used to live inline inside the audio-controls
 * context's `nextPodcastEpisode` callback. Moving them here makes them
 * unit-testable and gives the playback layer a single owner for "what plays
 * after this episode", matching the PositionController ownership model for
 * resume positions.
 *
 * Podcast entity ids are composite: `"<podcastId>:<episodeId>"`.
 */

export interface PodcastEntityRef {
    podcastId: string;
    episodeId: string;
}

/**
 * Split a composite podcast entity id. Returns null for ids without a
 * colon separator or with an empty side (":e1", "p1:", "").
 */
export function parsePodcastEntityId(entityId: string): PodcastEntityRef | null {
    const idx = entityId.indexOf(":");
    if (idx <= 0 || idx === entityId.length - 1) return null;
    return { podcastId: entityId.slice(0, idx), episodeId: entityId.slice(idx + 1) };
}

/**
 * Minimal structural shape of a queue entry. `types/podcast.ts` Episode is
 * structurally assignable to this, so the context can pass its queue straight
 * in without importing playback types into the UI layer.
 */
export interface EpisodeQueueItem {
    id: string;
    title: string;
    duration: number;
    mimeType?: string;
    progress?: {
        currentTime: number;
        progress: number;
        isFinished: boolean;
        lastPlayedAt: Date;
    } | null;
}

export type EpisodeAdvanceResult =
    | { kind: "advance"; next: EpisodeQueueItem }
    | { kind: "end-of-queue" }
    | { kind: "empty" };

/**
 * Decide what plays after the currently-playing episode.
 *
 * - "empty": no queue (null/empty) or no current episode — nothing to advance.
 * - "end-of-queue": the current episode is the last one, or is not found in
 *   the queue at all (stale queue) — the queue should be cleared.
 * - "advance": a following episode exists — play `next`.
 *
 * Matching is by bare episode id: the queue stores plain Episode objects while
 * the current entity id is composite (`podcastId:episodeId`). If the composite
 * id is malformed (no colon), the raw id is matched against the queue as a
 * fallback rather than silently ending the queue.
 */
export function advanceEpisodeQueue(
    currentEntityId: string | null | undefined,
    queue: EpisodeQueueItem[] | null | undefined
): EpisodeAdvanceResult {
    if (!queue || queue.length === 0) return { kind: "empty" };
    if (!currentEntityId) return { kind: "empty" };

    const ref = parsePodcastEntityId(currentEntityId);
    const currentEpisodeId = ref ? ref.episodeId : currentEntityId;
    const idx = queue.findIndex((ep) => ep.id === currentEpisodeId);

    if (idx < 0) return { kind: "end-of-queue" };
    if (idx < queue.length - 1) return { kind: "advance", next: queue[idx + 1] };
    return { kind: "end-of-queue" };
}