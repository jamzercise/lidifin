/**
 * Characterization tests for the acquisition download-source routing.
 *
 * The git history shows repeated bug fixes in this pipeline (Soulseek socket
 * leaks, playlist/import matching, job state). These tests lock down the
 * behaviour matrix that decides WHERE a download goes (Soulseek vs Lidarr,
 * primary vs fallback) and the DownloadJob rows it creates, so future
 * refactors of acquisitionService.ts / simpleDownloadManager.ts can be
 * verified against the current contract instead of rediscovered in production.
 *
 * Everything external is mocked: Prisma (../utils/db), system settings,
 * Soulseek, Lidarr (via simpleDownloadManager), MusicBrainz, Last.fm.
 */
import { prisma } from "../../utils/db";
import { getSystemSettings } from "../../utils/systemSettings";
import { soulseekService } from "../soulseek";
import { simpleDownloadManager } from "../simpleDownloadManager";
import { musicBrainzService } from "../musicbrainz";
import { lastFmService } from "../lastfm";
import { acquisitionService } from "../acquisitionService";

jest.mock("../../utils/db", () => ({
    prisma: {
        downloadJob: {
            create: jest.fn(),
            findFirst: jest.fn(),
            findUnique: jest.fn(),
            update: jest.fn(),
        },
    },
}));

jest.mock("../../utils/systemSettings", () => ({
    getSystemSettings: jest.fn(),
}));

jest.mock("../soulseek", () => ({
    soulseekService: {
        isAvailable: jest.fn(),
        searchAndDownloadBatch: jest.fn(),
    },
}));

jest.mock("../simpleDownloadManager", () => ({
    simpleDownloadManager: {
        startDownload: jest.fn(),
    },
}));

jest.mock("../musicbrainz", () => ({
    musicBrainzService: {
        getAlbumTracks: jest.fn(),
    },
}));

jest.mock("../lastfm", () => ({
    lastFmService: {
        getArtistCorrection: jest.fn(),
        getAlbumInfo: jest.fn(),
    },
}));

jest.mock("../lidarr", () => ({
    AcquisitionError: class AcquisitionError extends Error {},
    AcquisitionErrorType: {},
}));

const dj = (prisma as unknown as {
    downloadJob: {
        create: jest.Mock;
        findFirst: jest.Mock;
        findUnique: jest.Mock;
        update: jest.Mock;
    };
}).downloadJob;
const settings = getSystemSettings as unknown as jest.Mock;
const soulseek = soulseekService as unknown as {
    isAvailable: jest.Mock;
    searchAndDownloadBatch: jest.Mock;
};
const downloader = simpleDownloadManager as unknown as {
    startDownload: jest.Mock;
};
const mb = musicBrainzService as unknown as { getAlbumTracks: jest.Mock };
const lastfm = lastFmService as unknown as {
    getArtistCorrection: jest.Mock;
    getAlbumInfo: jest.Mock;
};

const USER = "user_123";
const MBID = "11111111-2222-3333-4444-555555555555";

interface SettingsOverrides {
    downloadSource?: "soulseek" | "lidarr";
    primaryFailureFallback?: "soulseek" | "lidarr" | "none" | null;
    lidarrEnabled?: boolean;
    lidarrUrl?: string | null;
    lidarrApiKey?: string | null;
    musicPath?: string | null;
    soulseekConcurrentDownloads?: number;
}

function mockSettings(overrides: SettingsOverrides = {}) {
    settings.mockResolvedValue({
        downloadSource: "soulseek",
        primaryFailureFallback: undefined,
        lidarrEnabled: false,
        lidarrUrl: null,
        lidarrApiKey: null,
        musicPath: "/music",
        soulseekConcurrentDownloads: 4,
        ...overrides,
    });
}

function tracks(n: number) {
    return Array.from({ length: n }, (_, i) => ({ title: `Track ${i + 1}` }));
}

function albumRequest(overrides: Record<string, unknown> = {}) {
    return {
        albumTitle: "OK Computer",
        artistName: "Radiohead",
        mbid: MBID,
        ...overrides,
    };
}

const context = { userId: USER };

beforeEach(() => {
    jest.clearAllMocks();
    mockSettings();
    soulseek.isAvailable.mockResolvedValue(false);
    soulseek.searchAndDownloadBatch.mockResolvedValue({
        successful: 0,
        files: [],
        errors: [],
    });
    downloader.startDownload.mockResolvedValue({
        success: false,
        error: "Lidarr not started",
    });
    mb.getAlbumTracks.mockResolvedValue(tracks(4));
    lastfm.getArtistCorrection.mockResolvedValue(null);
    lastfm.getAlbumInfo.mockResolvedValue(null);
    dj.create.mockResolvedValue({ id: "job-1", metadata: {} });
    dj.findFirst.mockResolvedValue(null);
    dj.findUnique.mockResolvedValue(null);
    dj.update.mockResolvedValue({});
});

describe("acquireAlbum — source availability matrix", () => {
    it("fails cleanly when no download source is available", async () => {
        // Soulseek unavailable + no Lidarr config => behavior matrix case 1.
        const result = await acquisitionService.acquireAlbum(
            albumRequest(),
            context
        );

        expect(result.success).toBe(false);
        expect(result.error).toMatch(/No download sources available/);
        expect(soulseek.searchAndDownloadBatch).not.toHaveBeenCalled();
        expect(downloader.startDownload).not.toHaveBeenCalled();
        expect(dj.create).not.toHaveBeenCalled();
    });

    it("routes to Soulseek when it is the only available source", async () => {
        soulseek.isAvailable.mockResolvedValue(true);
        soulseek.searchAndDownloadBatch.mockResolvedValue({
            successful: 4,
            files: [],
            errors: [],
        });

        const result = await acquisitionService.acquireAlbum(
            albumRequest(),
            context
        );

        expect(result.success).toBe(true);
        expect(result.source).toBe("soulseek");
        expect(result.downloadJobId).toBe("job-1");
        expect(result.tracksDownloaded).toBe(4);
        expect(soulseek.searchAndDownloadBatch).toHaveBeenCalledTimes(1);
        expect(downloader.startDownload).not.toHaveBeenCalled();
    });

    it("creates the DownloadJob row as pending with the album identity", async () => {
        soulseek.isAvailable.mockResolvedValue(true);
        soulseek.searchAndDownloadBatch.mockResolvedValue({
            successful: 4,
            files: [],
            errors: [],
        });

        await acquisitionService.acquireAlbum(albumRequest(), context);

        expect(dj.create).toHaveBeenCalledTimes(1);
        const data = dj.create.mock.calls[0][0].data;
        expect(data).toMatchObject({
            userId: USER,
            subject: "Radiohead - OK Computer",
            type: "album",
            targetMbid: MBID,
            status: "pending",
        });
        expect(data.metadata).toMatchObject({
            artistName: "Radiohead",
            albumTitle: "OK Computer",
            albumMbid: MBID,
        });
    });

    it("marks the job completed (with completedAt) on success", async () => {
        soulseek.isAvailable.mockResolvedValue(true);
        soulseek.searchAndDownloadBatch.mockResolvedValue({
            successful: 4,
            files: [],
            errors: [],
        });

        await acquisitionService.acquireAlbum(albumRequest(), context);

        const statuses = dj.update.mock.calls.map((c) => c[0].data.status);
        expect(statuses).toContain("completed");
        const completedCall = dj.update.mock.calls.find(
            (c) => c[0].data.status === "completed"
        );
        expect(completedCall[0].data.completedAt).toBeInstanceOf(Date);
    });

    it("fails the job when Soulseek finds zero tracks", async () => {
        soulseek.isAvailable.mockResolvedValue(true);
        // Default batch result: successful 0.

        const result = await acquisitionService.acquireAlbum(
            albumRequest(),
            context
        );

        expect(result.success).toBe(false);
        expect(result.error).toMatch(/No tracks found on Soulseek/);
        const failedCall = dj.update.mock.calls.find(
            (c) => c[0].data.status === "failed"
        );
        expect(failedCall[0].data.error).toMatch(/No tracks found on Soulseek/);
        expect(failedCall[0].data.completedAt).toBeInstanceOf(Date);
    });

    it("fails the job when fewer than half the tracks are found", async () => {
        soulseek.isAvailable.mockResolvedValue(true);
        soulseek.searchAndDownloadBatch.mockResolvedValue({
            successful: 1,
            files: [],
            errors: [],
        });

        const result = await acquisitionService.acquireAlbum(
            albumRequest(),
            context
        );

        // 4 tracks => threshold ceil(4 * 0.5) = 2; 1 < 2 => failure.
        expect(result.success).toBe(false);
        expect(result.error).toMatch(/Only 1\/4 tracks found/);
    });

    it("treats exactly half the tracks as success (boundary)", async () => {
        soulseek.isAvailable.mockResolvedValue(true);
        soulseek.searchAndDownloadBatch.mockResolvedValue({
            successful: 2,
            files: [],
            errors: [],
        });

        const result = await acquisitionService.acquireAlbum(
            albumRequest(),
            context
        );

        // threshold = ceil(4 * 0.5) = 2; 2 >= 2 => success.
        expect(result.success).toBe(true);
        expect(result.tracksDownloaded).toBe(2);
    });

    it("requires an album MBID for the Soulseek path", async () => {
        soulseek.isAvailable.mockResolvedValue(true);

        const result = await acquisitionService.acquireAlbum(
            albumRequest({ mbid: undefined }),
            context
        );

        expect(result.success).toBe(false);
        expect(result.error).toMatch(/Album MBID required for Soulseek/);
        expect(dj.create).not.toHaveBeenCalled();
    });

    it("rejects an invalid userId instead of tripping a FK constraint", async () => {
        soulseek.isAvailable.mockResolvedValue(true);

        const result = await acquisitionService.acquireAlbum(albumRequest(), {
            userId: "NaN",
        });

        expect(result.success).toBe(false);
        expect(result.error).toMatch(/Invalid userId in acquisition context/);
        expect(dj.create).not.toHaveBeenCalled();
    });

    it("reuses an existing active job for the same MBID instead of duplicating", async () => {
        soulseek.isAvailable.mockResolvedValue(true);
        dj.findFirst.mockResolvedValue({ id: "active-job" });
        soulseek.searchAndDownloadBatch.mockResolvedValue({
            successful: 4,
            files: [],
            errors: [],
        });

        const result = await acquisitionService.acquireAlbum(
            albumRequest(),
            context
        );

        expect(dj.create).not.toHaveBeenCalled();
        expect(result.downloadJobId).toBe("active-job");
    });

    it("honors context.existingJobId without creating a new row", async () => {
        soulseek.isAvailable.mockResolvedValue(true);
        soulseek.searchAndDownloadBatch.mockResolvedValue({
            successful: 4,
            files: [],
            errors: [],
        });

        const result = await acquisitionService.acquireAlbum(albumRequest(), {
            userId: USER,
            existingJobId: "pre-existing",
        });

        expect(dj.create).not.toHaveBeenCalled();
        expect(result.downloadJobId).toBe("pre-existing");
    });

    it("recovers from a P2002 unique-index race by reusing the winning job", async () => {
        soulseek.isAvailable.mockResolvedValue(true);
        soulseek.searchAndDownloadBatch.mockResolvedValue({
            successful: 4,
            files: [],
            errors: [],
        });
        const raceError = Object.assign(new Error("unique constraint"), {
            code: "P2002",
        });
        dj.create.mockRejectedValueOnce(raceError);
        // First findFirst (pre-create check) => null; second (race recovery)
        // => the job the concurrent request won with.
        dj.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({
            id: "raced-job",
        });

        const result = await acquisitionService.acquireAlbum(
            albumRequest(),
            context
        );

        expect(result.downloadJobId).toBe("raced-job");
    });
});

describe("acquireAlbum — track-list strategies", () => {
    it("falls back to Last.fm when MusicBrainz has no track list", async () => {
        soulseek.isAvailable.mockResolvedValue(true);
        mb.getAlbumTracks.mockResolvedValue([]);
        lastfm.getAlbumInfo.mockResolvedValue({
            tracks: { track: [{ name: "Airbag" }, { name: "Paranoid Android" }] },
        });
        soulseek.searchAndDownloadBatch.mockResolvedValue({
            successful: 2,
            files: [],
            errors: [],
        });

        const result = await acquisitionService.acquireAlbum(
            albumRequest(),
            context
        );

        expect(lastfm.getAlbumInfo).toHaveBeenCalledWith(
            "Radiohead",
            "OK Computer"
        );
        expect(result.success).toBe(true);
        const searched = soulseek.searchAndDownloadBatch.mock.calls[0][0];
        expect(searched.map((t: { title: string }) => t.title)).toEqual([
            "Airbag",
            "Paranoid Android",
        ]);
    });

    it("fails when neither MusicBrainz nor Last.fm can provide tracks", async () => {
        soulseek.isAvailable.mockResolvedValue(true);
        mb.getAlbumTracks.mockResolvedValue([]);
        lastfm.getAlbumInfo.mockResolvedValue(null);

        const result = await acquisitionService.acquireAlbum(
            albumRequest(),
            context
        );

        expect(result.success).toBe(false);
        expect(result.error).toMatch(
            /Could not get track list from MusicBrainz or Last\.fm/
        );
    });

    it("uses requestedTracks verbatim instead of looking up a track list", async () => {
        soulseek.isAvailable.mockResolvedValue(true);
        soulseek.searchAndDownloadBatch.mockResolvedValue({
            successful: 2,
            files: [],
            errors: [],
        });

        await acquisitionService.acquireAlbum(
            albumRequest({
                requestedTracks: [{ title: "Lucky" }, { title: "No Surprises" }],
            }),
            context
        );

        // No MusicBrainz/Last.fm lookup happened for the track list.
        expect(mb.getAlbumTracks).not.toHaveBeenCalled();
        const searched = soulseek.searchAndDownloadBatch.mock.calls[0][0];
        expect(searched).toHaveLength(2);
        expect(searched[0]).toMatchObject({ title: "Lucky" });
    });
});

describe("acquireAlbum — behavior matrix with both sources", () => {
    function bothSources(overrides: SettingsOverrides = {}) {
        mockSettings({
            lidarrEnabled: true,
            lidarrUrl: "http://lidarr:8686",
            lidarrApiKey: "***",
            ...overrides,
        });
        soulseek.isAvailable.mockResolvedValue(true);
    }

    it("auto-enables fallback when both sources exist and no setting is stored", async () => {
        bothSources(); // primaryFailureFallback undefined => auto-enable
        soulseek.searchAndDownloadBatch.mockResolvedValue({
            successful: 0,
            files: [],
            errors: [],
        });
        downloader.startDownload.mockResolvedValue({
            success: true,
            correlationId: "corr-1",
        });

        const result = await acquisitionService.acquireAlbum(
            albumRequest(),
            context
        );

        expect(soulseek.searchAndDownloadBatch).toHaveBeenCalled();
        expect(downloader.startDownload).toHaveBeenCalled();
        expect(result.success).toBe(true);
        expect(result.source).toBe("lidarr");
        expect(result.correlationId).toBe("corr-1");
    });

    it("respects an explicit 'none' fallback (no Lidarr attempt)", async () => {
        bothSources({ primaryFailureFallback: "none" });
        soulseek.searchAndDownloadBatch.mockResolvedValue({
            successful: 0,
            files: [],
            errors: [],
        });

        const result = await acquisitionService.acquireAlbum(
            albumRequest(),
            context
        );

        expect(soulseek.searchAndDownloadBatch).toHaveBeenCalled();
        expect(downloader.startDownload).not.toHaveBeenCalled();
        expect(result.success).toBe(false);
    });

    it("uses Lidarr as primary when the user prefers it", async () => {
        bothSources({ downloadSource: "lidarr", primaryFailureFallback: "none" });
        downloader.startDownload.mockResolvedValue({
            success: true,
            correlationId: "corr-lidarr",
        });

        const result = await acquisitionService.acquireAlbum(
            albumRequest(),
            context
        );

        expect(downloader.startDownload).toHaveBeenCalled();
        expect(soulseek.searchAndDownloadBatch).not.toHaveBeenCalled();
        expect(result.source).toBe("lidarr");
        expect(result.success).toBe(true);
    });

    it("falls back from Lidarr to Soulseek when configured and Lidarr fails", async () => {
        bothSources({
            downloadSource: "lidarr",
            primaryFailureFallback: "soulseek",
        });
        downloader.startDownload.mockResolvedValue({
            success: false,
            error: "Lidarr rejected",
        });
        soulseek.searchAndDownloadBatch.mockResolvedValue({
            successful: 4,
            files: [],
            errors: [],
        });

        const result = await acquisitionService.acquireAlbum(
            albumRequest(),
            context
        );

        expect(downloader.startDownload).toHaveBeenCalled();
        expect(soulseek.searchAndDownloadBatch).toHaveBeenCalled();
        expect(result.success).toBe(true);
        expect(result.source).toBe("soulseek");
    });

    it("passes the discovery-batch flag through to the Lidarr start call", async () => {
        bothSources({ downloadSource: "lidarr", primaryFailureFallback: "none" });
        downloader.startDownload.mockResolvedValue({ success: true });

        await acquisitionService.acquireAlbum(albumRequest(), {
            userId: USER,
            discoveryBatchId: "batch-1",
        });

        // startDownload(jobId, artist, album, mbid, userId, isDiscovery)
        const args = downloader.startDownload.mock.calls[0];
        expect(args[5]).toBe(true);
        expect(dj.create.mock.calls[0][0].data.discoveryBatchId).toBe("batch-1");
    });
});

describe("acquireTracks — individual track acquisition", () => {
    const requests = [
        { trackTitle: "Lucky", artistName: "Radiohead" },
        { trackTitle: "No Surprises", artistName: "Radiohead" },
    ];

    it("fails every request when Soulseek is unavailable", async () => {
        soulseek.isAvailable.mockResolvedValue(false);

        const results = await acquisitionService.acquireTracks(requests, context);

        expect(results).toHaveLength(2);
        expect(results.every((r) => !r.success)).toBe(true);
        expect(results[0].error).toBe("Soulseek not configured");
    });

    it("fails every request when the music path is not configured", async () => {
        soulseek.isAvailable.mockResolvedValue(true);
        mockSettings({ musicPath: null });

        const results = await acquisitionService.acquireTracks(requests, context);

        expect(results.every((r) => !r.success)).toBe(true);
        expect(results[0].error).toBe("Music path not configured");
    });

    it("maps batch successes to per-track results", async () => {
        soulseek.isAvailable.mockResolvedValue(true);
        soulseek.searchAndDownloadBatch.mockResolvedValue({
            successful: 2,
            files: [],
            errors: [],
        });

        const results = await acquisitionService.acquireTracks(requests, context);

        expect(results).toHaveLength(2);
        expect(results.every((r) => r.success && r.source === "soulseek")).toBe(
            true
        );
    });

    it("attributes per-track errors from the batch result", async () => {
        soulseek.isAvailable.mockResolvedValue(true);
        soulseek.searchAndDownloadBatch.mockResolvedValue({
            successful: 1,
            files: [],
            errors: ["Radiohead - Lucky: no files found"],
        });

        const results = await acquisitionService.acquireTracks(requests, context);

        const lucky = results.find((r) => r.error);
        expect(lucky?.error).toBe("Radiohead - Lucky: no files found");
        expect(results.filter((r) => r.success)).toHaveLength(1);
    });

    it("defaults the album to 'Unknown Album' for tracks without one", async () => {
        soulseek.isAvailable.mockResolvedValue(true);
        soulseek.searchAndDownloadBatch.mockResolvedValue({
            successful: 2,
            files: [],
            errors: [],
        });

        await acquisitionService.acquireTracks(requests, context);

        const searched = soulseek.searchAndDownloadBatch.mock.calls[0][0];
        expect(searched[0].album).toBe("Unknown Album");
    });

    it("turns a batch throw into per-track failures", async () => {
        soulseek.isAvailable.mockResolvedValue(true);
        soulseek.searchAndDownloadBatch.mockRejectedValue(
            new Error("socket exploded")
        );

        const results = await acquisitionService.acquireTracks(requests, context);

        expect(results.every((r) => r.error === "socket exploded")).toBe(true);
    });
});