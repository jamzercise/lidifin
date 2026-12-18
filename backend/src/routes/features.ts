import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireAdmin } from "../middleware/auth";
import { logger } from "../utils/logger";
import {
    FEATURES,
    IntegrationId,
    isRegisteredIntegration,
} from "../features/registry";
import {
    getFeatureAvailability,
    setFeatureEnabled,
} from "../features/resolver";
import {
    getAllIntegrationStatuses,
    probeIntegration,
    probeStaleIntegrations,
} from "../features/integrationHealth";

const router = Router();

// Build the toggle schema from the registry so newly registered features are
// accepted here automatically.
const featureTogglesSchema = z.object(
    Object.fromEntries(
        FEATURES.map((feature) => [feature.id, z.boolean().optional()])
    )
);

/**
 * GET /api/features
 * Resolved availability of every registered feature for this instance.
 * Any authenticated user may read this; the frontend uses it to hide nav
 * entries and pages for disabled features (N1).
 */
router.get("/", requireAuth, async (_req, res) => {
    try {
        // Lazy health refresh (N3): bounded by the probe TTL + per-integration
        // dedupe, so availability self-heals without blocking this response.
        void probeStaleIntegrations();
        const features = await getFeatureAvailability();
        res.json({ features });
    } catch (error) {
        logger.error("Get feature availability error:", error);
        res.status(500).json({ error: "Failed to get feature availability" });
    }
});

/**
 * PATCH /api/features
 * Admin-only feature toggles (N1 settings surface). Writes go through the
 * resolver so the settings cache is invalidated consistently.
 */
router.patch("/", requireAuth, requireAdmin, async (req, res) => {
    try {
        const toggles = featureTogglesSchema.parse(req.body);

        for (const feature of FEATURES) {
            const value = toggles[feature.id];
            if (typeof value === "boolean") {
                await setFeatureEnabled(feature.id, value);
            }
        }

        const features = await getFeatureAvailability();
        res.json({ features });
    } catch (error) {
        if (error instanceof z.ZodError) {
            return res
                .status(400)
                .json({ error: "Invalid request", details: error.issues });
        }
        logger.error("Update feature toggles error:", error);
        res.status(500).json({ error: "Failed to update feature toggles" });
    }
});

/**
 * GET /api/features/integrations
 * Admin-only integration diagnostics (N3): cached health state per registered
 * integration. Reading also kicks off a lazy refresh of stale probes
 * (fire-and-forget), so repeated reads converge on fresh state without the
 * request path ever blocking on a probe.
 */
router.get("/integrations", requireAuth, requireAdmin, async (_req, res) => {
    try {
        void probeStaleIntegrations();
        res.json({ integrations: getAllIntegrationStatuses() });
    } catch (error) {
        logger.error("Get integration statuses error:", error);
        res.status(500).json({ error: "Failed to get integration statuses" });
    }
});

/**
 * POST /api/features/integrations/:id/test
 * Admin-only: run a health probe for one integration now and return the fresh
 * result. Unknown ids 404 — the id space is the registry, not free-form.
 */
router.post(
    "/integrations/:id/test",
    requireAuth,
    requireAdmin,
    async (req, res) => {
        const id = req.params.id;
        if (!isRegisteredIntegration(id)) {
            return res.status(404).json({ error: "Unknown integration" });
        }
        try {
            const integration = await probeIntegration(id as IntegrationId);
            res.json({ integration });
        } catch (error) {
            logger.error(`Test integration ${id} error:`, error);
            res.status(500).json({ error: "Failed to test integration" });
        }
    }
);

export default router;