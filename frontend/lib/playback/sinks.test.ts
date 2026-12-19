/**
 * Position sinks — the adapter layer between PositionController (ms) and the
 * three backend stores (ListeningState ms, PodcastProgress s, AudiobookProgress s).
 *
 * Tests use a fake API client that captures requests, so the real controller
 * plumbing is exercised without network mocks.
 */
import { describe, it, expect, vi } from "vitest";
import { createPositionSinks, type PositionApiClient } from "./sinks";
import type { PositionRecord } from "./positionController";

interface CapturedCall {
    endpoint: string;
    method: string;
    body: unknown;
}

function makeClient(responder: (call: CapturedCall) => unknown) {
    const calls: CapturedCall[] = [];
    const client: PositionApiClient = {
        request: vi.fn(
            async (
                endpoint: string,
                options: { method?: string; body?: string } = {}
            ) => {
                const call: CapturedCall = {
                    endpoint,
                    method: options.method ?? "GET",
                    body: options.body ? JSON.parse(options.body) : undefined,
                };
                calls.push(call);
                return responder(call);
            }
            // vi.fn cannot express the generic method signature; the sink
            // only awaits the result, so the cast is safe here.
        ) as PositionApiClient["request"],
    };
    return { client, calls };
}

function record(overrides: Partial<PositionRecord> = {}): PositionRecord {
    return {
        kind: "music",
        entityId: "track-1",
        positionMs: 12_345,
        durationMs: 240_000,
        finished: false,
        ...overrides,
    };
}

describe("music sink → ListeningState (ms)", () => {
    it("saves position via POST /listening-state in ms", async () => {
        const { client, calls } = makeClient(() => ({}));
        const sinks = createPositionSinks(client);
        await sinks.save(record({ kind: "music", entityId: "track-1", positionMs: 12_345 }));
        expect(calls).toHaveLength(1);
        expect(calls[0].endpoint).toBe("/listening-state");
        expect(calls[0].method).toBe("POST");
        expect(calls[0].body).toMatchObject({ kind: "music", entityId: "track-1", positionMs: 12_345 });
    });

    it("loads resume position from GET /listening-state", async () => {
        const { client } = makeClient((call) => {
            if (call.method === "GET" && call.endpoint.startsWith("/listening-state")) {
                return { positionMs: 54_321 };
            }
            throw new Error("unexpected call " + call.method + " " + call.endpoint);
        });
        const sinks = createPositionSinks(client);
        await expect(sinks.load("music", "track-1")).resolves.toBe(54_321);
    });

    it("load returns null on 404 (never played)", async () => {
        const err = Object.assign(new Error("Not Found"), { status: 404 });
        const { client } = makeClient(() => {
            throw err;
        });
        const sinks = createPositionSinks(client);
        await expect(sinks.load("music", "track-1")).resolves.toBeNull();
    });
});

describe("podcast sink → PodcastProgress (seconds)", () => {
    it("saves position converted ms → seconds", async () => {
        const { client, calls } = makeClient(() => ({}));
        const sinks = createPositionSinks(client);
        await sinks.save(
            record({ kind: "podcast", entityId: "pod-1:ep-1", positionMs: 12_345, durationMs: 3_600_000, finished: true })
        );
        expect(calls).toHaveLength(1);
        expect(calls[0].endpoint).toBe("/podcasts/pod-1/episodes/ep-1/progress");
        expect(calls[0].method).toBe("POST");
        expect(calls[0].body).toMatchObject({ currentTime: 12.345, duration: 3600, isFinished: true });
    });

    it("loads resume position converted seconds → ms", async () => {
        const { client } = makeClient((call) => {
            if (call.method === "GET" && call.endpoint === "/podcasts/pod-1/episodes/ep-1/progress") {
                return { currentTime: 60.5 };
            }
            throw new Error("unexpected call " + call.method + " " + call.endpoint);
        });
        const sinks = createPositionSinks(client);
        await expect(sinks.load("podcast", "pod-1:ep-1")).resolves.toBe(60_500);
    });

    it("load returns null on 404", async () => {
        const err = Object.assign(new Error("Not Found"), { status: 404 });
        const { client } = makeClient(() => {
            throw err;
        });
        const sinks = createPositionSinks(client);
        await expect(sinks.load("podcast", "pod-1:ep-1")).resolves.toBeNull();
    });
});

describe("audiobook sink → AudiobookProgress (seconds)", () => {
    it("saves position converted ms → seconds", async () => {
        const { client, calls } = makeClient(() => ({}));
        const sinks = createPositionSinks(client);
        await sinks.save(record({ kind: "audiobook", entityId: "abs-1", positionMs: 90_000, durationMs: 1_800_000 }));
        expect(calls).toHaveLength(1);
        expect(calls[0].endpoint).toBe("/audiobooks/abs-1/progress");
        expect(calls[0].method).toBe("POST");
        expect(calls[0].body).toMatchObject({ currentTime: 90, duration: 1800, isFinished: false });
    });

    it("loads resume position from GET /audiobooks/:id progress (seconds → ms)", async () => {
        const { client } = makeClient((call) => {
            if (call.method === "GET" && call.endpoint === "/audiobooks/abs-1") {
                return { progress: { currentTime: 30 } };
            }
            throw new Error("unexpected call " + call.method + " " + call.endpoint);
        });
        const sinks = createPositionSinks(client);
        await expect(sinks.load("audiobook", "abs-1")).resolves.toBe(30_000);
    });

    it("load returns null when the book has no progress record", async () => {
        const { client } = makeClient((call) => {
            if (call.method === "GET" && call.endpoint === "/audiobooks/abs-1") {
                return { progress: null };
            }
            throw new Error("unexpected call");
        });
        const sinks = createPositionSinks(client);
        await expect(sinks.load("audiobook", "abs-1")).resolves.toBeNull();
    });
});