export type { EpisodeProgress, Episode } from "@/types/podcast";
import type { Episode } from "@/types/podcast";

export interface Podcast {
    id: string;
    title: string;
    author: string;
    description?: string;
    coverUrl: string;
    autoDownloadEpisodes: boolean;
    genres?: string[];
    feedUrl?: string;
    /** G2: feed freshness fields (additive on GET /podcasts* responses). */
    lastRefreshed?: string | null;
    autoRefresh?: boolean;
    refreshInterval?: number | null;
    episodes: Episode[];
}

export interface PodcastPreview {
    title: string;
    author: string;
    description?: string;
    coverUrl: string;
    genres?: string[];
    feedUrl?: string;
    itunesId?: string;
    isSubscribed: boolean;
    subscribedPodcastId?: string;
    episodeCount?: number;
    previewEpisodes?: Array<{
        title: string;
        publishedAt: string;
        duration: number;
    }>;
}

export interface SimilarPodcast {
    id: string;
    title: string;
    author: string;
    coverUrl?: string;
    episodeCount?: number;
}


















