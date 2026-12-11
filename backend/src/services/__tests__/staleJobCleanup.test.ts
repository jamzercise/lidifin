/**
 * Characterization tests for the stale-job cleanup service.
 *
 * This is the "jobs still processing after a restart get reconciled" safety
 * net: it flips stale pending/processing rows to failed across DownloadJob,
 * DiscoveryBatch, SpotifyImportJob, and trims BullMQ retention. The thresholds
 * and where-clauses below are the current contract — if you change one, the
 * README/CHANGELOG should say so deliberately.
 *
 * Note: two stale-job mechanisms exist — startup reconciliation in
 * postStartup.ts fails jobs `processing` >30min (by startedAt), while this
 * service's on-demand cleanup uses a 2h threshold on createdAt. These tests
 * lock THIS service's behaviour.
 */
import { prisma } from "../../utils/db";
import { queues } from "../../workers/queues";
import { audioAnalysisCleanupService } from "../audioAnalysisCleanup";
import { staleJobCleanupService } from "../staleJobCleanup";

jest.mock("../../utils/db", () => ({
    prisma: {
        downloadJob: { findMany: jest.fn(), updateMany: jest.fn() },
        discoveryBatch: { findMany: jest.fn(), updateMany: jest.fn() },
        spotifyImportJob: { findMany: jest.fn(), updateMany: jest.fn() },
    },
}));

jest.mock("../../workers/queues", () => ({
    queues: [
        { name: "library-scan", clean: jest.fn() },
        { name: "discover-weekly", clean: jest.fn() },
        { name: "image-optimization", clean: jest.fn() },
        { name: "file-validation", clean: jest.fn() },
    ],
}));

jest.mock("../audioAnalysisCleanup", () => ({
    audioAnalysisCleanupService: {
        cleanupStaleProcessing: jest.fn(),
    },
}));

jest.mock("../spotifyImport", () => ({
    ACTIVE_IMPORT_STATUSES: [
        "pending",
        "downloading",
        "scanning",
        "creating_playlist",
        "matching_tracks",
    ],
}));

const dj = (prisma as unknown as {
    downloadJob: { findMany: jest.Mock; updateMany: jest.Mock };
}).downloadJob;
const db = (prisma as unknown as {
    discoveryBatch: { findMany: jest.Mock; updateMany: jest.Mock };
    spotifyImportJob: { findMany: jest.Mock; updateMany: jest.Mock };
});
const queueMocks = queues as unknown as Array<{
    name: string;
    clean: jest.Mock;
}>;
const audioCleanup = audioAnalysisCleanupService as unknown as {
    cleanupStaleProcessing: jest.Mock;
};

const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

beforeEach(() => {
    jest.clearAllMocks();
    dj.findMany.mockResolvedValue([]);
    dj.updateMany.mockResolvedValue({ count: 0 });
    db.discoveryBatch.findMany.mockResolvedValue([]);
    db.discoveryBatch.updateMany.mockResolvedValue({ count: 0 });
    db.spotifyImportJob.findMany.mockResolvedValue([]);
    db.spotifyImportJob.updateMany.mockResolvedValue({ count: 0 });
    queueMocks.forEach((q) => q.clean.mockResolvedValue([]));
    audioCleanup.cleanupStaleProcessing.mockResolvedValue({
        reset: 0,
        permanentlyFailed: 0,
    });
});

describe("cleanupAll — happy path with nothing stale", () => {
    it("reports zero cleaned and still trims every queue", async () => {
        const result = await staleJobCleanupService.cleanupAll();

        expect(result.totalCleaned).toBe(0);
        expect(result.downloadJobs).toEqual({ cleaned: 0, ids: [] });
        // Every queue gets cleaned for both completed and failed.
        expect(queueMocks).toHaveLength(4);
        queueMocks.forEach((q) => {
            expect(q.clean).toHaveBeenCalledTimes(2);
            expect(q.clean).toHaveBeenCalledWith(
                SEVEN_DAYS_MS,
                10_000,
                "completed"
            );
            expect(q.clean).toHaveBeenCalledWith(
                SEVEN_DAYS_MS,
                10_000,
                "failed"
            );
        });
        expect(audioCleanup.cleanupStaleProcessing).toHaveBeenCalledTimes(1);
    });
});

describe("cleanupAll — stale download jobs", () => {
    it("fails pending/processing jobs older than the 2h threshold", async () => {
        dj.findMany.mockResolvedValue([
            { id: "j1", subject: "A - B", createdAt: new Date(0) },
            { id: "j2", subject: "C - D", createdAt: new Date(0) },
        ]);

        const result = await staleJobCleanupService.cleanupAll();

        expect(result.downloadJobs.cleaned).toBe(2);
        expect(result.downloadJobs.ids.sort()).toEqual(["j1", "j2"]);

        // The lookup only considers active statuses older than the cutoff.
        const where = dj.findMany.mock.calls[0][0].where;
        expect(where.status.in).toEqual(["pending", "processing"]);
        expect(where.createdAt.lt).toBeInstanceOf(Date);
        // cutoff = now - 2h
        const ageMs = Date.now() - where.createdAt.lt.getTime();
        expect(ageMs).toBeGreaterThan(TWO_HOURS_MS - 5_000);
        expect(ageMs).toBeLessThan(TWO_HOURS_MS + 5_000);

        const update = dj.updateMany.mock.calls[0][0];
        expect(update.data.status).toBe("failed");
        expect(update.data.error).toMatch(/Cleaned up as stale/);
        expect(update.data.completedAt).toBeInstanceOf(Date);
    });

    it("counts cleaned download jobs toward totalCleaned", async () => {
        dj.findMany.mockResolvedValue([{ id: "j1", createdAt: new Date(0) }]);

        const result = await staleJobCleanupService.cleanupAll();

        expect(result.totalCleaned).toBeGreaterThanOrEqual(1);
    });
});

describe("cleanupAll — stale discovery batches", () => {
    it("fails stale batches and cascades to their download jobs", async () => {
        db.discoveryBatch.findMany.mockResolvedValue([
            { id: "b1", status: "downloading", createdAt: new Date(0) },
        ]);

        const result = await staleJobCleanupService.cleanupAll();

        expect(result.discoveryBatches.cleaned).toBe(1);

        const batchWhere = db.discoveryBatch.findMany.mock.calls[0][0].where;
        expect(batchWhere.status.in).toEqual(["downloading", "scanning"]);
        const batchAgeMs = Date.now() - batchWhere.createdAt.lt.getTime();
        expect(batchAgeMs).toBeGreaterThan(ONE_HOUR_MS - 5_000);
        expect(batchAgeMs).toBeLessThan(ONE_HOUR_MS + 5_000);

        // Batch itself -> failed
        expect(db.discoveryBatch.updateMany.mock.calls[0][0].data.status).toBe(
            "failed"
        );
        // Cascade: DownloadJobs referencing the batch are failed too.
        expect(dj.updateMany).toHaveBeenCalled();
        const cascade = dj.updateMany.mock.calls.find((c) =>
            c[0].where?.discoveryBatchId !== undefined
        );
        expect(cascade[0].data.status).toBe("failed");
        expect(cascade[0].data.error).toMatch(/Parent batch cleaned up as stale/);
    });
});

describe("cleanupAll — stale Spotify import jobs", () => {
    it("fails import jobs stuck in an active status past the threshold", async () => {
        db.spotifyImportJob.findMany.mockResolvedValue([
            { id: "s1", playlistName: "Mix", createdAt: new Date(0) },
        ]);

        const result = await staleJobCleanupService.cleanupAll();

        expect(result.spotifyImportJobs.cleaned).toBe(1);

        const where = db.spotifyImportJob.findMany.mock.calls[0][0].where;
        expect(where.status.in).toEqual([
            "pending",
            "downloading",
            "scanning",
            "creating_playlist",
            "matching_tracks",
        ]);

        expect(db.spotifyImportJob.updateMany.mock.calls[0][0].data.status).toBe(
            "failed"
        );
    });
});

describe("cleanupAll — resilience", () => {
    it("swallows a failing queue clean and keeps the rest", async () => {
        queueMocks[1].clean.mockRejectedValue(new Error("redis exploded"));

        const result = await staleJobCleanupService.cleanupAll();

        // The other three queues were still attempted.
        expect(queueMocks[0].clean).toHaveBeenCalled();
        expect(queueMocks[2].clean).toHaveBeenCalled();
        expect(queueMocks[3].clean).toHaveBeenCalled();
        expect(result.totalCleaned).toBe(0);
    });

    it("surfaces audio-analysis reset counts in the total", async () => {
        audioCleanup.cleanupStaleProcessing.mockResolvedValue({
            reset: 3,
            permanentlyFailed: 1,
        });

        const result = await staleJobCleanupService.cleanupAll();

        expect(result.audioAnalysis).toEqual({
            reset: 3,
            permanentlyFailed: 1,
        });
        expect(result.totalCleaned).toBe(4);
    });
});