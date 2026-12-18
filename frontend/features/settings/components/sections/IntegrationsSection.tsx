"use client";

import { useCallback, useEffect, useState } from "react";
import { SettingsSection, SettingsRow } from "../ui";
import { InlineStatus, type StatusType } from "@/components/ui/InlineStatus";
import { api } from "@/lib/api";
import type {
    IntegrationId,
    IntegrationState,
    IntegrationStatus,
} from "@/lib/api/features";

const INTEGRATION_DESCRIPTIONS: Record<IntegrationId, string> = {
    audiobookshelf:
        "Audiobook browsing and playback is served by your Audiobookshelf server.",
    jellyfin: "The music library and streaming source for this instance.",
    lidarr: "Music acquisition and metadata (Lidarr).",
    soulseek:
        "P2P acquisition network. Health reflects whether a live Soulseek session exists.",
    audiomuse: "AI mood-playlist generation (AudioMuse-AI).",
    spotify: "Spotify metadata enrichment credentials.",
    lastfm: "Artist bios and images (Last.fm API key).",
};

const STATE_STYLES: Record<
    IntegrationState,
    { label: string; className: string }
> = {
    healthy: {
        label: "Healthy",
        className: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
    },
    unhealthy: {
        label: "Unhealthy",
        className: "bg-red-500/15 text-red-400 border-red-500/30",
    },
    unconfigured: {
        label: "Not configured",
        className: "bg-gray-500/15 text-gray-400 border-gray-500/30",
    },
    unknown: {
        label: "Unknown",
        className: "bg-amber-500/15 text-amber-400 border-amber-500/30",
    },
};

function StateBadge({ state }: { state: IntegrationState }) {
    const style = STATE_STYLES[state];
    return (
        <span
            className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border ${style.className}`}
        >
            {style.label}
        </span>
    );
}

function formatCheckedAt(checkedAtMs: number | null): string {
    if (checkedAtMs === null) return "Never probed";
    try {
        return `Last probe ${new Date(checkedAtMs).toLocaleTimeString()}`;
    } catch {
        return "Last probe unavailable";
    }
}

/**
 * N3 settings surface: admin-only integration diagnostics backed by
 * GET/POST /api/features/integrations (backend/src/features/integrationHealth.ts).
 *
 * States are cached server-side and refreshed lazily (TTL-bounded); the Test
 * button forces an immediate probe for one integration. Features that require
 * an unhealthy integration become unavailable instance-wide — this card is
 * where admins see why.
 */
export function IntegrationsSection() {
    const [statuses, setStatuses] = useState<IntegrationStatus[] | null>(null);
    const [testingId, setTestingId] = useState<IntegrationId | null>(null);
    const [status, setStatus] = useState<StatusType>("idle");
    const [statusMessage, setStatusMessage] = useState<string>("");

    const load = useCallback(async () => {
        try {
            const next = await api.getIntegrationStatuses();
            setStatuses(next);
            setStatus("idle");
            setStatusMessage("");
        } catch (error: unknown) {
            console.error("[IntegrationsSection] Failed to load statuses:", error);
            setStatus("error");
            setStatusMessage("Failed to load integration statuses.");
        }
    }, []);

    useEffect(() => {
        void load();
    }, [load]);

    const handleTest = async (id: IntegrationId) => {
        setTestingId(id);
        setStatus("loading");
        setStatusMessage("");
        try {
            const fresh = await api.testIntegration(id);
            setStatuses((prev) =>
                prev
                    ? prev.map((entry) => (entry.id === id ? fresh : entry))
                    : [fresh]
            );
            setStatus("idle");
        } catch (error: unknown) {
            console.error(`[IntegrationsSection] Test failed for ${id}:`, error);
            setStatus("error");
            setStatusMessage(`Failed to test ${id}. Please try again.`);
        } finally {
            setTestingId(null);
        }
    };

    return (
        <SettingsSection
            id="integrations"
            title="Integrations"
            description="Health of each external integration. Probes run lazily against stored settings; use Test for an immediate check. Features that require an unhealthy integration are hidden instance-wide."
        >
            {(statuses ?? []).map((entry) => (
                <SettingsRow
                    key={entry.id}
                    label={entry.label}
                    description={
                        <>
                            {INTEGRATION_DESCRIPTIONS[entry.id]}{" "}
                            <span className="text-gray-600">
                                {formatCheckedAt(entry.checkedAtMs)}
                            </span>
                            {entry.lastError && (
                                <span
                                    className="text-red-400/80"
                                    title={entry.lastError}
                                >
                                    {" "}
                                    — {entry.lastError}
                                </span>
                            )}
                        </>
                    }
                >
                    <div className="flex items-center gap-3">
                        <StateBadge state={entry.state} />
                        <button
                            type="button"
                            onClick={() => void handleTest(entry.id)}
                            disabled={testingId === entry.id}
                            className={`px-3 py-1 text-sm font-medium rounded-full transition-colors ${
                                testingId === entry.id
                                    ? "opacity-50 cursor-not-allowed bg-[#282828] text-gray-400"
                                    : "bg-[#282828] text-white hover:bg-[#333]"
                            }`}
                        >
                            {testingId === entry.id ? "Testing…" : "Test"}
                        </button>
                    </div>
                </SettingsRow>
            ))}
            {statuses === null && status !== "error" && (
                <p className="text-xs text-gray-500 py-2">Loading…</p>
            )}
            <InlineStatus
                status={status}
                message={statusMessage}
                onClear={() => setStatus("idle")}
            />
        </SettingsSection>
    );
}