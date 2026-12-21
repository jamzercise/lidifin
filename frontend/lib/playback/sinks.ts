/**
 * Position sinks — the adapter layer between PositionController (which works
 * exclusively in milliseconds) and the three backend stores:
 *
 *   music      → ListeningState   (positionMs, ms)
 *   podcast    → PodcastProgress  (currentTime, seconds)
 *   audiobook  → AudiobookProgress(currentTime, seconds)
 *
 * This module owns every unit conversion and endpoint mapping, so the
 * controller and the React wiring never deal with seconds.
 */
import type { ContentKind, PositionRecord } from "./positionController";
import { parsePodcastEntityId } from "./episodeQueue";

export interface PositionApiClient {
    request<T>(endpoint: string, options?: { method?: string; body?: string }): Promise<T>;
}

export interface PositionSinks {
    save: (record: PositionRecord) => Promise<void>;
    /** Server-side resume position in ms; null when nothing is stored. */
    load: (kind: ContentKind, entityId: string) => Promise<number | null>;
}

function is404(err: unknown): boolean {
    return (
        typeof err === "object" &&
        err !== null &&
        (err as { status?: number }).status === 404
    );
}

function splitPodcastEntityId(entityId: string): { podcastId: string; episodeId: string } {
    // Parsing lives in episodeQueue.ts (shared with the episode-queue decision
    // logic); this keeps the sink's fail-loud contract on malformed ids.
    const ref = parsePodcastEntityId(entityId);
    if (!ref) {
        throw new Error(`Invalid podcast entity id: ${entityId}`);
    }
    return ref;
}

export function createPositionSinks(client: PositionApiClient): PositionSinks {
    return {
        save: async (record: PositionRecord): Promise<void> => {
            switch (record.kind) {
                case "music": {
                    await client.request("/listening-state", {
                        method: "POST",
                        body: JSON.stringify({
                            kind: "music",
                            entityId: record.entityId,
                            trackId: record.entityId,
                            // Finished tracks restart from the beginning on
                            // next play; ListeningState has no finished flag.
                            positionMs: record.finished
                                ? 0
                                : Math.round(record.positionMs),
                        }),
                    });
                    break;
                }
                case "podcast": {
                    const { podcastId, episodeId } = splitPodcastEntityId(record.entityId);
                    await client.request(`/podcasts/${podcastId}/episodes/${episodeId}/progress`, {
                        method: "POST",
                        body: JSON.stringify({
                            currentTime: record.positionMs / 1000,
                            duration: record.durationMs / 1000,
                            isFinished: record.finished,
                        }),
                    });
                    break;
                }
                case "audiobook": {
                    await client.request(`/audiobooks/${record.entityId}/progress`, {
                        method: "POST",
                        body: JSON.stringify({
                            currentTime: record.positionMs / 1000,
                            duration: record.durationMs / 1000,
                            isFinished: record.finished,
                        }),
                    });
                    break;
                }
            }
        },

        load: async (kind: ContentKind, entityId: string): Promise<number | null> => {
            try {
                if (kind === "music") {
                    const data = await client.request<{ positionMs?: number }>(
                        `/listening-state?kind=music&entityId=${encodeURIComponent(entityId)}`
                    );
                    return typeof data?.positionMs === "number" ? data.positionMs : null;
                }
                if (kind === "podcast") {
                    const { podcastId, episodeId } = splitPodcastEntityId(entityId);
                    const data = await client.request<{ currentTime?: number }>(
                        `/podcasts/${podcastId}/episodes/${episodeId}/progress`
                    );
                    return typeof data?.currentTime === "number" ? data.currentTime * 1000 : null;
                }
                // audiobook
                const data = await client.request<{
                    progress?: { currentTime?: number } | null;
                }>(`/audiobooks/${entityId}`);
                const ct = data?.progress?.currentTime;
                return typeof ct === "number" ? ct * 1000 : null;
            } catch (err) {
                if (is404(err)) return null;
                throw err;
            }
        },
    };
}