import { describe, it, expect } from "vitest";
import { parsePodcastEntityId, advanceEpisodeQueue, type EpisodeQueueItem } from "./episodeQueue";

function ep(id: string, title = `Episode ${id}`): EpisodeQueueItem {
    return { id, title, duration: 1800 };
}

describe("parsePodcastEntityId", () => {
    it("splits a composite podcastId:episodeId", () => {
        expect(parsePodcastEntityId("show-1:ep-42")).toEqual({
            podcastId: "show-1",
            episodeId: "ep-42",
        });
    });

    it("keeps colons inside the episode id (split on first colon)", () => {
        expect(parsePodcastEntityId("show:ep:extra")).toEqual({
            podcastId: "show",
            episodeId: "ep:extra",
        });
    });

    it("returns null for ids without a usable separator", () => {
        expect(parsePodcastEntityId("no-colon")).toBeNull();
        expect(parsePodcastEntityId(":ep-1")).toBeNull();
        expect(parsePodcastEntityId("show:")).toBeNull();
        expect(parsePodcastEntityId("")).toBeNull();
    });
});

describe("advanceEpisodeQueue", () => {
    const queue = [ep("e1"), ep("e2"), ep("e3")];

    it("advances to the following episode mid-queue", () => {
        const result = advanceEpisodeQueue("show:e1", queue);
        expect(result.kind).toBe("advance");
        if (result.kind === "advance") expect(result.next.id).toBe("e2");
    });

    it("reports end-of-queue on the last episode", () => {
        expect(advanceEpisodeQueue("show:e3", queue).kind).toBe("end-of-queue");
    });

    it("reports end-of-queue for a single-item queue", () => {
        expect(advanceEpisodeQueue("show:e1", [ep("e1")]).kind).toBe("end-of-queue");
    });

    it("reports empty for a null or empty queue", () => {
        expect(advanceEpisodeQueue("show:e1", null).kind).toBe("empty");
        expect(advanceEpisodeQueue("show:e1", []).kind).toBe("empty");
    });

    it("reports empty when there is no current episode", () => {
        expect(advanceEpisodeQueue(null, queue).kind).toBe("empty");
        expect(advanceEpisodeQueue(undefined, queue).kind).toBe("empty");
        expect(advanceEpisodeQueue("", queue).kind).toBe("empty");
    });

    it("reports end-of-queue when the current episode is not in the queue (stale queue)", () => {
        expect(advanceEpisodeQueue("show:missing", queue).kind).toBe("end-of-queue");
    });

    it("matches a malformed (non-composite) current id against the queue as a fallback", () => {
        // A bare episode id without a colon should still match queue entries
        // rather than silently ending the queue.
        const result = advanceEpisodeQueue("e1", queue);
        expect(result.kind).toBe("advance");
        if (result.kind === "advance") expect(result.next.id).toBe("e2");
    });

    it("passes queue items through by reference", () => {
        const item = ep("e2");
        const result = advanceEpisodeQueue("show:e1", [ep("e1"), item, ep("e3")]);
        expect(result.kind).toBe("advance");
        if (result.kind === "advance") expect(result.next).toBe(item);
    });
});