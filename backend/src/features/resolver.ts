/**
 * Feature availability resolver — the single place that decides what is
 * available on this instance.
 *
 *   available(feature) = adminEnabled(feature)
 *                       AND every required integration is healthy
 *
 * Slice 3 (N3): integration health is live — features/resolver.ts asks
 * features/integrationHealth.ts, which probes each integration against stored
 * settings (lazily, TTL-cached) and reports unhealthy only after a failed
 * probe. unknown/unconfigured fail open, so availability never regresses
 * below the admin toggle until a probe proves otherwise.
 *
 * Consumers must use this module (or the /api/features surface) instead of
 * reading raw SystemSettings columns; see docs/roadmap-brainstorm.md.
 */

import { Prisma } from "@prisma/client";
import { prisma } from "../utils/db";
import { logger } from "../utils/logger";
import {
    getSystemSettings,
    invalidateSystemSettingsCache,
} from "../utils/systemSettings";
import {
    FEATURES,
    FeatureDefinition,
    FeatureId,
    getFeatureDefinition,
} from "./registry";
import { integrationHealthy } from "./integrationHealth";

type SettingsShape = Record<string, unknown> | null;

function resolveFeatureEnabled(
    feature: FeatureDefinition,
    settings: SettingsShape
): boolean {
    if (!settings) return feature.defaultValue;
    const value = settings[feature.settingsColumn];
    return typeof value === "boolean" ? value : feature.defaultValue;
}

/** Resolved availability for every registered feature. */
export async function getFeatureAvailability(): Promise<
    Record<FeatureId, boolean>
> {
    const settings = await getSystemSettings();
    const availability = {} as Record<FeatureId, boolean>;
    for (const feature of FEATURES) {
        availability[feature.id] =
            resolveFeatureEnabled(feature, settings) &&
            feature.requires.every((integration) =>
                integrationHealthy(integration)
            );
    }
    return availability;
}

/** Convenience for single-feature checks in route guards. */
export async function isFeatureEnabled(id: FeatureId): Promise<boolean> {
    const availability = await getFeatureAvailability();
    return availability[id];
}

/**
 * Persist an admin toggle for a feature (N1 settings surface). Writes the
 * feature's backing SystemSettings column and invalidates the settings cache
 * so the change is visible immediately.
 */
export async function setFeatureEnabled(
    id: FeatureId,
    enabled: boolean
): Promise<void> {
    const feature = getFeatureDefinition(id);
    if (!feature) {
        throw new Error(`Unknown feature: ${id}`);
    }

    // Dynamic column write. Loose typing matches the established pattern for
    // SystemSettings writes (see the `encryptedData: any` in
    // routes/systemSettings.ts); the column name comes from the registry, so
    // it is always one of the registered settings columns.
    const data: any = { [feature.settingsColumn]: enabled };
    try {
        const result = await prisma.systemSettings.updateMany({
            where: { id: "default" },
            data,
        });
        if (result.count === 0) {
            // No settings row yet (fresh install, no prior GET /system-settings).
            await prisma.systemSettings.create({
                data: { id: "default", ...data },
            });
        }
    } catch (error) {
        if (
            error instanceof Prisma.PrismaClientKnownRequestError &&
            error.code === "P2002"
        ) {
            // Another writer created the row concurrently; the update will
            // now succeed.
            await prisma.systemSettings.updateMany({
                where: { id: "default" },
                data,
            });
        } else {
            throw error;
        }
    }
    invalidateSystemSettingsCache();
    logger.info(`[FEATURES] Feature "${id}" ${enabled ? "enabled" : "disabled"}`);
}