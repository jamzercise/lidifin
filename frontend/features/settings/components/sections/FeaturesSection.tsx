"use client";

import { useState } from "react";
import { SettingsSection, SettingsRow, SettingsToggle } from "../ui";
import { InlineStatus, type StatusType } from "@/components/ui/InlineStatus";
import { useFeatureAvailability } from "@/lib/feature-availability-context";
import { api } from "@/lib/api";
import type { FeatureId } from "@/lib/api/features";

const FEATURE_ROWS: Array<{ id: FeatureId; label: string; description: string }> = [
    {
        id: "audiobooks",
        label: "Audiobooks",
        description:
            "Audiobook browsing and playback (Audiobookshelf integration). When disabled, audiobooks are hidden from navigation, search, and the home page.",
    },
    {
        id: "podcasts",
        label: "Podcasts",
        description:
            "Podcast browsing and playback. When disabled, podcasts are hidden from navigation, search, and the home page.",
    },
];

/**
 * N1 settings surface: admin-only feature toggles backed by
 * PATCH /api/features (backend/src/features/). Changes apply immediately —
 * the availability context is refreshed so nav/pages update without a reload.
 */
export function FeaturesSection() {
    const { features, refresh } = useFeatureAvailability();
    const [saving, setSaving] = useState(false);
    const [status, setStatus] = useState<StatusType>("idle");
    const [statusMessage, setStatusMessage] = useState<string>("");

    const handleToggle = async (id: FeatureId, checked: boolean) => {
        setSaving(true);
        setStatus("loading");
        setStatusMessage("");
        try {
            await api.updateFeatureToggles({ [id]: checked });
            refresh();
            setStatus("success");
            setStatusMessage(`${id === "audiobooks" ? "Audiobooks" : "Podcasts"} ${checked ? "enabled" : "disabled"}.`);
        } catch (error: unknown) {
            console.error(`[FeaturesSection] Failed to update ${id}:`, error);
            setStatus("error");
            setStatusMessage(`Failed to update ${id}. Please try again.`);
        } finally {
            setSaving(false);
        }
    };

    return (
        <SettingsSection
            id="features"
            title="Features"
            description="Feature availability for this instance. Disabled features are hidden from navigation, search, and playback. Changes apply immediately."
        >
            {FEATURE_ROWS.map((row) => (
                <SettingsRow
                    key={row.id}
                    label={row.label}
                    description={row.description}
                    htmlFor={`feature-toggle-${row.id}`}
                >
                    <SettingsToggle
                        id={`feature-toggle-${row.id}`}
                        checked={features[row.id]}
                        onChange={(checked) => handleToggle(row.id, checked)}
                        disabled={saving}
                    />
                </SettingsRow>
            ))}
            <InlineStatus
                status={status}
                message={statusMessage}
                onClear={() => setStatus("idle")}
            />
        </SettingsSection>
    );
}