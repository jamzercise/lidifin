import { Request, Response, NextFunction } from "express";
import { FeatureId, isRegisteredFeature } from "./registry";
import { isFeatureEnabled } from "./resolver";

/**
 * Express middleware factory that gates a route group behind a registered
 * feature (N1). When the feature is disabled instance-wide, requests get a
 * 404 so the surface behaves as if the routes don't exist.
 *
 * Usage: `router.use(featureGate("podcasts"));` at the top of a router.
 */
export function featureGate(featureId: FeatureId) {
    if (!isRegisteredFeature(featureId)) {
        throw new Error(`featureGate: unknown feature "${featureId}"`);
    }
    return async (_req: Request, res: Response, next: NextFunction) => {
        if (await isFeatureEnabled(featureId)) {
            return next();
        }
        res.status(404).json({ error: `${featureId} feature is disabled` });
    };
}