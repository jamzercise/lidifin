import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireAdmin } from "../middleware/auth";
import { logger } from "../utils/logger";
import { FEATURES } from "../features/registry";
import {
    getFeatureAvailability,
    setFeatureEnabled,
} from "../features/resolver";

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

export default router;