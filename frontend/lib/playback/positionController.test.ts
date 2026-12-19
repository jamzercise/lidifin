/**
 * PositionController unit tests (N2: listening-position persistence).
 *
 * The controller is pure logic with injected effects (save/load/storage/timers),
 * so these tests exercise the real controller — no module mocking.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
    PositionController,
    type PositionRecord,
    type PositionControllerDeps,
} from "./positionController";

function makeRecord(overrides: Partial<PositionRecord> = {}): PositionRecord {
    return {
        kind: "podcast",
        entityId: "pod1:ep1",
        positionMs: 0,
        durationMs: 3600_000,
        finished: false,
        ...overrides,
    };
}

interface Harness {
    controller: PositionController;
    save: ReturnType<typeof vi.fn>;
    load: ReturnType<typeof vi.fn>;
    storageMap: Map<string, string>;
    deps: PositionControllerDeps;
}

function makeHarness(overrides: Partial<PositionControllerDeps> = {}): Harness {
    const save = vi.fn(async (_record: PositionRecord) => {});
    const load = vi.fn(async (_kind: string, _entityId: string) => null as number | null);
    const storageMap = new Map<string, string>();
    const storage = {
        get: (key: string) => storageMap.get(key) ?? null,
        set: (key: string, value: string) => void storageMap.set(key, value),
        remove: (key: string) => void storageMap.delete(key),
    };
    const deps: PositionControllerDeps = { save, load, storage, ...overrides };
    const controller = new PositionController(deps);
    return { controller, save, load, storageMap, deps };
}

describe("PositionController — throttled persistence during playback", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("does not save synchronously on tick", () => {
        const h = makeHarness();
        h.controller.tick(makeRecord({ positionMs: 1000 }));
        expect(h.save).not.toHaveBeenCalled();
    });

    it("saves at most once per throttle window, with the latest position", () => {
        const h = makeHarness();
        // Several ticks inside one window collapse to a single save.
        h.controller.tick(makeRecord({ positionMs: 1000 }));
        h.controller.tick(makeRecord({ positionMs: 2000 }));
        h.controller.tick(makeRecord({ positionMs: 3000 }));
        vi.advanceTimersByTime(5000);
        expect(h.save).toHaveBeenCalledTimes(1);
        expect(h.save).toHaveBeenCalledWith(
            expect.objectContaining({ positionMs: 3000 })
        );
    });

    it("keeps saving every window while playback continues", () => {
        const h = makeHarness();
        h.controller.tick(makeRecord({ positionMs: 1000 }));
        vi.advanceTimersByTime(5000);
        h.controller.tick(makeRecord({ positionMs: 6000 }));
        vi.advanceTimersByTime(5000);
        expect(h.save).toHaveBeenCalledTimes(2);
        expect(h.save).toHaveBeenLastCalledWith(
            expect.objectContaining({ positionMs: 6000 })
        );
    });
});

describe("PositionController — lifecycle flush (pause / seek / end / tab close)", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("flush saves immediately with the latest position", () => {
        const h = makeHarness();
        h.controller.tick(makeRecord({ positionMs: 42_000 }));
        h.controller.flush();
        expect(h.save).toHaveBeenCalledTimes(1);
        expect(h.save).toHaveBeenCalledWith(
            expect.objectContaining({ positionMs: 42_000 })
        );
    });

    it("flush cancels the pending throttle timer (no double save)", () => {
        const h = makeHarness();
        h.controller.tick(makeRecord({ positionMs: 1000 }));
        h.controller.flush();
        vi.advanceTimersByTime(10_000);
        expect(h.save).toHaveBeenCalledTimes(1);
    });

    it("flush with an unchanged position does not re-save", () => {
        const h = makeHarness();
        h.controller.tick(makeRecord({ positionMs: 1000 }));
        h.controller.flush();
        h.controller.flush();
        h.controller.flush();
        expect(h.save).toHaveBeenCalledTimes(1);
    });

    it("a finished record saves even when the position is unchanged", () => {
        const h = makeHarness();
        h.controller.tick(makeRecord({ positionMs: 1000, finished: false }));
        h.controller.flush();
        expect(h.save).toHaveBeenCalledTimes(1);
        h.controller.tick(makeRecord({ positionMs: 1000, finished: true }));
        h.controller.flush();
        expect(h.save).toHaveBeenCalledTimes(2);
        expect(h.save).toHaveBeenLastCalledWith(
            expect.objectContaining({ positionMs: 1000, finished: true })
        );
    });

    it("flush before any tick is a no-op", () => {
        const h = makeHarness();
        h.controller.flush();
        expect(h.save).not.toHaveBeenCalled();
    });
});

describe("PositionController — resume (server-authoritative, local fallback)", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("resume returns the server position", async () => {
        const h = makeHarness();
        h.deps.load = vi.fn(async () => 125_000);
        const ctrl = new PositionController(h.deps);
        await expect(ctrl.resume("podcast", "pod1:ep1")).resolves.toBe(125_000);
    });

    it("server position wins over the local mirror", async () => {
        const h = makeHarness();
        // Local mirror says 999_000, server says 125_000 → server wins.
        h.deps.storage.set("lidifin_position_podcast:pod1:ep1", "999000");
        h.deps.load = vi.fn(async () => 125_000);
        const ctrl = new PositionController(h.deps);
        await expect(ctrl.resume("podcast", "pod1:ep1")).resolves.toBe(125_000);
    });

    it("resume falls back to the local mirror when the server lookup fails", async () => {
        const h = makeHarness();
        h.deps.load = vi.fn(async () => {
            throw new Error("network down");
        });
        const ctrl = new PositionController(h.deps);
        // Playing ticks populate the local mirror…
        ctrl.tick(makeRecord({ positionMs: 42_000 }));
        vi.advanceTimersByTime(5000);
        // …so resume survives an offline server.
        await expect(ctrl.resume("podcast", "pod1:ep1")).resolves.toBe(42_000);
    });

    it("resume returns 0 when the server has nothing and no mirror exists", async () => {
        const h = makeHarness();
        const ctrl = new PositionController(h.deps);
        await expect(ctrl.resume("music", "track-xyz")).resolves.toBe(0);
    });

    it("resume ignores a corrupt local mirror", async () => {
        const h = makeHarness();
        h.deps.storage.set("lidifin_position_podcast:pod1:ep1", "not-a-number");
        h.deps.load = vi.fn(async () => {
            throw new Error("network down");
        });
        const ctrl = new PositionController(h.deps);
        await expect(ctrl.resume("podcast", "pod1:ep1")).resolves.toBe(0);
    });
});