import { describe, it, expect } from "vitest";
import { clampSeekTime, shouldResumePosition, RESUME_MIN_POS_MS, RESUME_MAX_ENGINE_TIME_SEC } from "./seekPolicy";

describe("clampSeekTime", () => {
    it("leaves an in-range time untouched", () => {
        expect(clampSeekTime(45, 300, 300)).toBe(45);
    });

    it("clamps negative times to 0", () => {
        expect(clampSeekTime(-10, 300, 300)).toBe(0);
    });

    it("clamps above the media duration when both durations are known", () => {
        expect(clampSeekTime(999, 300, 300)).toBe(300);
    });

    it("uses the smaller of media and engine duration as the maximum", () => {
        // Engine reports a shorter duration than the media metadata (stream
        // still buffering, or metadata optimistic) — clamp to the engine's.
        expect(clampSeekTime(250, 300, 120)).toBe(120);
        expect(clampSeekTime(250, 120, 300)).toBe(120);
    });

    it("falls back to the known duration when only one is positive", () => {
        expect(clampSeekTime(999, 300, 0)).toBe(300);
        expect(clampSeekTime(999, 0, 300)).toBe(300);
    });

    it("only applies the lower bound when neither duration is known", () => {
        expect(clampSeekTime(999, 0, 0)).toBe(999);
        expect(clampSeekTime(-5, 0, 0)).toBe(0);
    });

    it("treats negative durations as unknown", () => {
        expect(clampSeekTime(50, -1, 300)).toBe(50);
        expect(clampSeekTime(-50, 300, -1)).toBe(0);
    });
});

describe("shouldResumePosition", () => {
    it("applies a stored position well past the start threshold", () => {
        expect(shouldResumePosition(45_000, 0)).toBe(true);
        expect(shouldResumePosition(45_000, 1.0)).toBe(true);
    });

    it("ignores positions at or below the minimum resume threshold", () => {
        expect(shouldResumePosition(RESUME_MIN_POS_MS, 0)).toBe(false);
        expect(shouldResumePosition(0, 0)).toBe(false);
        expect(shouldResumePosition(1_999, 0)).toBe(false);
    });

    it("does not override an engine that has already advanced past the guard", () => {
        expect(shouldResumePosition(45_000, RESUME_MAX_ENGINE_TIME_SEC)).toBe(false);
        expect(shouldResumePosition(45_000, 10)).toBe(false);
    });

    it("boundary values behave as documented", () => {
        expect(shouldResumePosition(RESUME_MIN_POS_MS + 1, 0)).toBe(true);
        expect(shouldResumePosition(RESUME_MIN_POS_MS, 0)).toBe(false);
        expect(shouldResumePosition(45_000, RESUME_MAX_ENGINE_TIME_SEC - 0.1)).toBe(true);
        expect(shouldResumePosition(45_000, RESUME_MAX_ENGINE_TIME_SEC)).toBe(false);
    });
});