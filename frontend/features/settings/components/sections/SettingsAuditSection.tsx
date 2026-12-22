"use client";

import { useQuery } from "@tanstack/react-query";
import { SettingsSection } from "../ui";
import { api } from "@/lib/api";
import type { SettingsChangeEntry } from "@/lib/api/settings";

function formatValue(value: string | null): string {
    return value === null ? "(unset)" : value;
}

function formatAt(at: string): string {
    const d = new Date(at);
    return Number.isNaN(d.getTime()) ? at : d.toLocaleString();
}

/**
 * G3 settings audit trail: admin-only, newest-first list of system-settings
 * changes (GET /api/system-settings/changes). Secret fields arrive
 * presence-only ("set"/"unset") — values never leave the server.
 */
export function SettingsAuditSection() {
    const { data, isPending, isError } = useQuery({
        queryKey: ["system-settings-changes"],
        queryFn: () => api.getSystemSettingsChanges(50),
    });

    const entries: SettingsChangeEntry[] = data?.changes ?? [];

    return (
        <SettingsSection
            id="change-log"
            title="Change Log"
            description="Recent system-settings changes, newest first. Secret values are recorded presence-only and never leave the server."
        >
            {isPending && <p className="text-xs text-gray-500 py-2">Loading…</p>}
            {isError && (
                <p className="text-xs text-red-400 py-2">
                    Failed to load settings change log.
                </p>
            )}
            {!isPending && !isError && entries.length === 0 && (
                <p className="text-xs text-gray-500 py-2">
                    No settings changes recorded yet.
                </p>
            )}
            {entries.map((entry, index) => (
                <div
                    key={`${entry.at}-${entry.field}-${index}`}
                    className="flex items-baseline justify-between gap-4 py-2 border-b border-white/5 last:border-0"
                >
                    <div className="min-w-0">
                        <span className="text-sm font-medium text-white">
                            {entry.field}
                        </span>
                        <span className="ml-2 text-xs text-gray-500">
                            {entry.actor} · {formatAt(entry.at)}
                        </span>
                    </div>
                    <div
                        className="text-xs text-gray-400 text-right max-w-[45%] truncate"
                        title={`${formatValue(entry.oldValue)} → ${formatValue(entry.newValue)}`}
                    >
                        {formatValue(entry.oldValue)} → {formatValue(entry.newValue)}
                    </div>
                </div>
            ))}
        </SettingsSection>
    );
}