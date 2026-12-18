"use client";

/**
 * Feature registry availability context (backend/src/features/ — the N1/N3
 * roadmap track). Reflects what this instance has ENABLED (GET /api/features),
 * as opposed to frontend/lib/features-context.tsx which reflects what external
 * integrations can PROVIDE (musicCNN / vibeEmbeddings capability detection).
 * The two are deliberately separate — see locked decision #4 in
 * docs/roadmap-brainstorm.md.
 *
 * Fail-closed: if the availability fetch fails, features stay hidden (same
 * policy as the capability context). The backend remains the authoritative
 * enforcer (403/404 on disabled-feature routes); hiding surfaces in the UI is
 * best-effort polish, never the security boundary.
 */

import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useState,
    type ReactNode,
} from "react";
import { api } from "./api";
import type { FeatureAvailability } from "./api/features";

const DEFAULT_FEATURES: FeatureAvailability = {
    audiobooks: false,
    podcasts: false,
};

interface FeatureAvailabilityState {
    features: FeatureAvailability;
    loading: boolean;
    /** Re-fetch availability (e.g. after an admin toggles a feature). */
    refresh: () => void;
}

const FeatureAvailabilityContext = createContext<FeatureAvailabilityState>({
    features: DEFAULT_FEATURES,
    loading: true,
    refresh: () => {},
});

export function FeatureAvailabilityProvider({ children }: { children: ReactNode }) {
    const [features, setFeatures] = useState<FeatureAvailability>(DEFAULT_FEATURES);
    const [loading, setLoading] = useState(true);

    const load = useCallback(() => {
        api
            .getFeatureAvailability()
            .then((availability) => {
                // Merge over defaults so a future backend that omits a key
                // cannot leave a surface permanently hidden.
                setFeatures({ ...DEFAULT_FEATURES, ...availability });
            })
            .catch((error) => {
                console.error("[FeatureAvailability] Failed to load feature availability:", error);
                setFeatures(DEFAULT_FEATURES);
            })
            .finally(() => setLoading(false));
    }, []);

    useEffect(() => {
        load();
    }, [load]);

    return (
        <FeatureAvailabilityContext.Provider value={{ features, loading, refresh: load }}>
            {children}
        </FeatureAvailabilityContext.Provider>
    );
}

export function useFeatureAvailability(): FeatureAvailabilityState {
    return useContext(FeatureAvailabilityContext);
}