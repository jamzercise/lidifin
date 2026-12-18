"use client";

import Link from "next/link";
import { Ban } from "lucide-react";

interface FeatureDisabledStateProps {
    featureName: string;
    description?: string;
}

/**
 * Calmer replacement for the backend's 403/404 when a user navigates directly
 * to a page whose feature is disabled on this instance (N1 enforcement).
 * The server-side gate remains authoritative; this is UX only.
 */
export function FeatureDisabledState({ featureName, description }: FeatureDisabledStateProps) {
    return (
        <div className="min-h-screen bg-black flex items-center justify-center px-4">
            <div className="text-center max-w-md">
                <div className="w-16 h-16 mx-auto mb-6 rounded-full bg-white/5 flex items-center justify-center">
                    <Ban className="w-8 h-8 text-gray-400" strokeWidth={1.5} />
                </div>
                <h1 className="text-2xl font-bold text-white mb-3">
                    {featureName} is disabled
                </h1>
                <p className="text-gray-400 mb-8">
                    {description ??
                        "This feature has been turned off for this instance by an administrator."}
                </p>
                <Link
                    href="/"
                    className="inline-flex items-center gap-2 px-6 py-3 bg-primary-600 hover:bg-primary-700 text-white rounded-lg font-medium transition-colors"
                >
                    Back to Home
                </Link>
            </div>
        </div>
    );
}