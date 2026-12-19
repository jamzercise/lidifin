/**
 * App-level PositionController singleton.
 *
 * The controller and sinks are pure/testable (see positionController.ts and
 * sinks.ts); this module is the only place that binds them to the real
 * `api` client and `localStorage`. UI code should call
 * `getPositionController()` rather than constructing its own.
 */
import { api } from "@/lib/api";
import { createPositionSinks } from "./sinks";
import {
    PositionController,
    type PositionControllerDeps,
    type PositionStorage,
} from "./positionController";

/** localStorage adapter that never throws (private mode / quota / SSR). */
export const browserStorage: PositionStorage = {
    get(key: string): string | null {
        try {
            return typeof localStorage !== "undefined"
                ? localStorage.getItem(key)
                : null;
        } catch {
            return null;
        }
    },
    set(key: string, value: string): void {
        try {
            if (typeof localStorage !== "undefined") {
                localStorage.setItem(key, value);
            }
        } catch {
            /* quota / private mode — server remains the source of truth */
        }
    },
    remove(key: string): void {
        try {
            if (typeof localStorage !== "undefined") {
                localStorage.removeItem(key);
            }
        } catch {
            /* ignore */
        }
    },
};

let instance: PositionController | null = null;

/** Factory exposed for tests / future DI. */
export function createPositionController(
    overrides: Partial<PositionControllerDeps> = {}
): PositionController {
    const sinks = createPositionSinks(api);
    return new PositionController({
        save: sinks.save,
        load: sinks.load,
        storage: browserStorage,
        ...overrides,
    });
}

/** Lazy app singleton — one controller for the whole session. */
export function getPositionController(): PositionController {
    if (!instance) {
        instance = createPositionController();
    }
    return instance;
}