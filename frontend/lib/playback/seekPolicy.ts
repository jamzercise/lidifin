/**
 * Pure seek/resume decision policies (N2 completion slice).
 *
 * These two decisions used to be inlined in the audio-controls context and
 * the Howler audio element respectively. Extracting them makes the edge-case
 * behaviour testable and documents that the playback layer — not UI components —
 * owns position decisions.
 */

/**
 * Clamp a requested seek time into the playable range.
 *
 * Mirrors the previous inline logic exactly:
 * - When both the media duration and the engine duration are known and
 *   positive, the effective maximum is the smaller of the two.
 * - When only one is known, it is the maximum.
 * - When neither is known, only the lower bound (0) applies.
 */
export function clampSeekTime(
    time: number,
    mediaDuration: number,
    engineDuration: number
): number {
    const maxDuration =
        mediaDuration > 0 && engineDuration > 0
            ? Math.min(mediaDuration, engineDuration)
            : mediaDuration || engineDuration || 0;
    return maxDuration > 0 ? Math.min(Math.max(time, 0), maxDuration) : Math.max(time, 0);
}

/**
 * A resume position at or below this many ms is treated as "start from the
 * beginning" — resuming a couple of seconds in is not meaningful.
 */
export const RESUME_MIN_POS_MS = 2000;

/**
 * The engine must still be near the start (this many seconds in) for a resume
 * to apply. If playback has already advanced — e.g. the user seeked, or a
 * stale in-memory position was used to start the stream — the live engine
 * position wins over the stored one.
 */
export const RESUME_MAX_ENGINE_TIME_SEC = 1.5;

/**
 * Whether a stored resume position should be applied to the engine.
 * Single owner of the resume guard; the audio element delegates to this.
 */
export function shouldResumePosition(resumePosMs: number, engineTimeSec: number): boolean {
    return resumePosMs > RESUME_MIN_POS_MS && engineTimeSec < RESUME_MAX_ENGINE_TIME_SEC;
}