/**
 * Characterization tests for the download-job lifecycle in
 * simpleDownloadManager — the state machine that turns Lidarr webhooks into
 * DownloadJob transitions and reconciles orphaned/stale jobs against Lidarr.
 *
 * These tests LOCK IN CURRENT BEHAVIOUR. Everything external is mocked with the
 * factory-mock pattern used across src/services/__tests__/ (see
 * acquisitionService.test.ts): prisma (../../utils/db), lidarr (../lidarr),
 * system settings, notifications, and the lazily-imported discoverWeekly /
 * spotifyImport services. soulseek.ts is NOT imported by simpleDownloadManager
 * (Soulseek jobs are only filtered by `metadata.source` string), so there is
 * nothing to mock there — the "slskd/soulseek_direct jobs are skipped" case is
 * covered directly below.
 *
 * The transactional handlers run inside `withTransaction` → `prisma.$transaction`
 * → the manager passes the *prisma mock itself* as the `tx` client, so a single
 * set of `dj.*` mocks governs both the in-transaction and post-transaction calls.
 */

import { prisma } from "../../utils/db";
import { lidarrService } from "../lidarr";
import { getSystemSettings } from "../../utils/systemSettings";
import { notificationPolicyService } from "../notificationPolicyService";
import { notificationService } from "../notificationService";
import { discoverWeeklyService } from "../discoverWeekly";
import { spotifyImportService } from "../spotifyImport";
import { musicBrainzService } from "../musicbrainz";
import { simpleDownloadManager } from "../simpleDownloadManager";

// ─── Module mocks (hoisted above imports by ts-jest) ────────────────────────

jest.mock("../../utils/db", () => {
    const downloadJob = {
        findFirst: jest.fn(),
        findMany: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
        create: jest.fn(),
        count: jest.fn(),
    };
    const userDiscoverConfig = { findUnique: jest.fn() };
    const prisma: any = {
        downloadJob,
        userDiscoverConfig,
        // Interactive-transaction shim: hand the operation callback the prisma
        // mock itself so `tx.downloadJob.*` hits the same jest mocks.
        $transaction: jest.fn(async (fn: any) => fn(prisma)),
    };
    return { prisma };
});

jest.mock("../lidarr", () => {
    class AcquisitionError extends Error {
        public readonly type: any;
        public readonly isRecoverable: boolean;
        constructor(message: string, type?: any, isRecoverable = true) {
            super(message);
            this.name = "AcquisitionError";
            this.type = type;
            this.isRecoverable = isRecoverable;
        }
    }
    return {
        lidarrService: {
            isAlbumAvailableInSnapshot: jest.fn(),
            isDownloadActiveInSnapshot: jest.fn(),
            getArtistAlbums: jest.fn(),
            addAlbum: jest.fn(),
        },
        AcquisitionError,
        // Enum-like: return the accessed key so any member reference resolves.
        AcquisitionErrorType: new Proxy({} as any, {
            get: (_target, prop) => prop,
        }),
    };
});

jest.mock("../../utils/systemSettings", () => ({
    getSystemSettings: jest.fn(),
}));

jest.mock("../notificationPolicyService", () => ({
    notificationPolicyService: { evaluateNotification: jest.fn() },
}));

jest.mock("../notificationService", () => ({
    notificationService: {
        notifyDownloadComplete: jest.fn(),
        notifyDownloadFailed: jest.fn(),
    },
}));

jest.mock("../discoverWeekly", () => ({
    discoverWeeklyService: { checkBatchCompletion: jest.fn() },
}));

jest.mock("../spotifyImport", () => ({
    spotifyImportService: { checkImportCompletion: jest.fn() },
}));

jest.mock("../musicbrainz", () => ({
    musicBrainzService: { getReleaseGroup: jest.fn() },
}));

jest.mock("../../utils/playlistLogger", () => ({
    sessionLog: jest.fn(),
}));

jest.mock("../../utils/logger", () => ({
    logger: {
        debug: jest.fn(),
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
    },
}));

// ─── Mock accessors ──────────────────────────────────────────────────────────

const dj: any = (prisma as any).downloadJob;
const userDiscoverConfig: any = (prisma as any).userDiscoverConfig;
const txSpy: jest.Mock = (prisma as any).$transaction;
const lidarrSvc: any = lidarrService;
const settingsMock: jest.Mock = getSystemSettings as any;
const policyMock: jest.Mock = (notificationPolicyService as any)
    .evaluateNotification;
const notifSvc: any = notificationService;
const dwSvc: any = discoverWeeklyService;
const spSvc: any = spotifyImportService;

const MIN = 60 * 1000;

/** A DownloadJob row shaped the way Prisma would hand one back. */
function makeJob(overrides: Record<string, any> = {}) {
    return {
        id: "job-1",
        userId: "user-1",
        subject: "Radiohead - OK Computer",
        status: "processing",
        type: "album",
        targetMbid: null,
        lidarrRef: null,
        lidarrAlbumId: null,
        artistMbid: null,
        discoveryBatchId: null,
        createdAt: new Date(),
        metadata: {},
        ...overrides,
    };
}

/** A ReconciliationSnapshot with a queue Map keyed by downloadId. */
function makeSnapshot(
    queue: Array<{
        downloadId: string;
        status?: string;
        progress?: number;
        title?: string;
        id?: number;
    }> = []
): any {
    const queueMap = new Map<string, any>();
    queue.forEach((item, i) => {
        queueMap.set(item.downloadId, {
            id: item.id ?? i + 1,
            downloadId: item.downloadId,
            status: item.status ?? "completed",
            progress: item.progress,
            title: item.title ?? "",
        });
    });
    return {
        queue: queueMap,
        albumsByMbid: new Map(),
        albumsByTitle: new Map(),
        fetchedAt: new Date(),
    };
}

beforeEach(() => {
    jest.clearAllMocks();

    // prisma downloadJob defaults
    dj.findFirst.mockResolvedValue(null);
    dj.findMany.mockResolvedValue([]);
    dj.findUnique.mockResolvedValue(null);
    dj.update.mockResolvedValue({});
    dj.updateMany.mockResolvedValue({ count: 0 });
    dj.create.mockResolvedValue({ id: "created-job", userId: "user-9" });
    dj.count.mockResolvedValue(0);
    userDiscoverConfig.findUnique.mockResolvedValue(null);
    txSpy.mockImplementation(async (fn: any) => fn(prisma));

    // lidarr snapshot helpers (synchronous in the real service)
    lidarrSvc.isAlbumAvailableInSnapshot.mockReturnValue(false);
    lidarrSvc.isDownloadActiveInSnapshot.mockReturnValue({ active: false });
    lidarrSvc.getArtistAlbums.mockResolvedValue([]);
    lidarrSvc.addAlbum.mockResolvedValue(undefined);

    // settings: no Lidarr configured → removeFromLidarrQueue/blocklist no-op
    settingsMock.mockResolvedValue({});

    // notifications suppressed by default
    policyMock.mockResolvedValue({ shouldNotify: false, reason: "suppressed" });
    notifSvc.notifyDownloadComplete.mockResolvedValue(undefined);
    notifSvc.notifyDownloadFailed.mockResolvedValue(undefined);

    // lazy imports resolve to no-ops
    dwSvc.checkBatchCompletion.mockResolvedValue(undefined);
    spSvc.checkImportCompletion.mockResolvedValue(undefined);
    (musicBrainzService as any).getReleaseGroup.mockResolvedValue(null);
});

// ═══════════════════════════════════════════════════════════════════════════
// onDownloadGrabbed
// ═══════════════════════════════════════════════════════════════════════════

describe("onDownloadGrabbed", () => {
    it("short-circuits when a job already tracks this downloadId (idempotent re-delivery)", async () => {
        const existing = makeJob({
            id: "existing-1",
            status: "processing",
            metadata: { downloadId: "dl-1" },
        });
        dj.findFirst.mockResolvedValue(existing);

        const result = await simpleDownloadManager.onDownloadGrabbed(
            "dl-1",
            "mbid-1",
            "OK Computer",
            "Radiohead",
            123
        );

        expect(result).toEqual({ matched: true, jobId: "existing-1" });
        expect(dj.findMany).not.toHaveBeenCalled();
        expect(dj.update).not.toHaveBeenCalled();
        expect(dj.create).not.toHaveBeenCalled();
    });

    it("attaches downloadId to an active job matched by targetMbid", async () => {
        dj.findFirst.mockResolvedValue(null); // idempotency miss
        const active = makeJob({
            id: "active-1",
            status: "processing",
            targetMbid: "mbid-1",
            lidarrRef: null,
        });
        dj.findMany.mockResolvedValue([active]);

        const result = await simpleDownloadManager.onDownloadGrabbed(
            "dl-1",
            "mbid-1",
            "OK Computer",
            "Radiohead",
            0
        );

        expect(result).toEqual({ matched: true, jobId: "active-1" });
        expect(dj.update).toHaveBeenCalledTimes(1);
        const arg = dj.update.mock.calls[0][0];
        expect(arg.where).toEqual({ id: "active-1" });
        expect(arg.data.status).toBe("processing");
        expect(arg.data.lidarrRef).toBe("dl-1");
        expect(arg.data.targetMbid).toBe("mbid-1");
        expect(arg.data.metadata.downloadId).toBe("dl-1");
        expect(arg.data.metadata.lidarrMbid).toBe("mbid-1");
        expect(dj.create).not.toHaveBeenCalled();
    });

    it("creates a tracking job when no active match, no duplicate, and a recent artist job exists", async () => {
        const recentArtist = makeJob({
            id: "recent-1",
            type: "artist",
            userId: "user-9",
            status: "completed",
        });
        // findFirst is called for: idempotency (metadata path), duplicate-by-MBID
        // (targetMbid), and recent-artist (type). Branch on the where clause so
        // the assertion does not depend on call order.
        dj.findFirst.mockImplementation(async ({ where }: any) => {
            if (where?.type === "artist") return recentArtist;
            if (where?.targetMbid !== undefined) return null;
            if (where?.metadata?.path) return null;
            return null;
        });
        dj.findMany.mockResolvedValue([]); // no active jobs, no dup candidates

        const result = await simpleDownloadManager.onDownloadGrabbed(
            "dl-1",
            "mbid-1",
            "OK Computer",
            "Radiohead",
            55
        );

        expect(result).toEqual({ matched: true, jobId: "created-job" });
        expect(dj.create).toHaveBeenCalledTimes(1);
        const created = dj.create.mock.calls[0][0].data;
        expect(created.userId).toBe("user-9");
        expect(created.type).toBe("album");
        expect(created.status).toBe("processing");
        expect(created.lidarrRef).toBe("dl-1");
        expect(created.targetMbid).toBe("mbid-1");
        expect(created.metadata.source).toBe("lidarr-auto-grab");
    });

    it("returns matched:false when a duplicate job already exists for the MBID", async () => {
        const duplicate = makeJob({
            id: "dup-1",
            targetMbid: "mbid-1",
            status: "completed",
        });
        // First findFirst (idempotency) → null; second (duplicate-by-MBID) → dup.
        dj.findFirst.mockResolvedValueOnce(null).mockResolvedValue(duplicate);

        const result = await simpleDownloadManager.onDownloadGrabbed(
            "dl-1",
            "mbid-1",
            "OK Computer",
            "Radiohead",
            0
        );

        expect(result).toEqual({ matched: false });
        expect(dj.create).not.toHaveBeenCalled();
        expect(dj.update).not.toHaveBeenCalled();
    });

    it("returns matched:false when no user can be determined (no recent artist job)", async () => {
        dj.findFirst.mockResolvedValue(null); // idempotency, dup, recent all null
        dj.findMany.mockResolvedValue([]);

        const result = await simpleDownloadManager.onDownloadGrabbed(
            "dl-1",
            "mbid-1",
            "OK Computer",
            "Radiohead",
            0
        );

        expect(result).toEqual({ matched: false });
        expect(dj.create).not.toHaveBeenCalled();
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// onDownloadComplete (incl. idempotent re-delivery)
// ═══════════════════════════════════════════════════════════════════════════

describe("onDownloadComplete", () => {
    it("short-circuits on idempotent re-delivery: no re-processing, no re-notification", async () => {
        const completed = makeJob({
            id: "done-1",
            status: "completed",
            userId: "user-1",
            discoveryBatchId: null,
            metadata: { downloadId: "dl-1" },
        });
        dj.findFirst.mockResolvedValue(completed);

        const result = await simpleDownloadManager.onDownloadComplete("dl-1");

        expect(result.jobId).toBe("done-1");
        // Early-return happens before the active-job search and completion update.
        expect(dj.findMany).not.toHaveBeenCalled();
        expect(dj.update).not.toHaveBeenCalled();
        expect(dj.updateMany).not.toHaveBeenCalled();
        // No userId on the idempotent return → notification path is skipped.
        expect(policyMock).not.toHaveBeenCalled();
        expect(notifSvc.notifyDownloadComplete).not.toHaveBeenCalled();
    });

    it("marks the matched active job complete (by lidarrRef) and reports its id", async () => {
        dj.findFirst.mockResolvedValue(null); // idempotency miss
        const active = makeJob({
            id: "active-1",
            status: "processing",
            lidarrRef: "dl-1",
            userId: "user-1",
        });
        dj.findMany.mockResolvedValue([active]);

        const result = await simpleDownloadManager.onDownloadComplete("dl-1");

        expect(result.jobId).toBe("active-1");
        expect(dj.update).toHaveBeenCalledTimes(1);
        const arg = dj.update.mock.calls[0][0];
        expect(arg.where).toEqual({ id: "active-1" });
        expect(arg.data.status).toBe("completed");
        expect(arg.data.error).toBeNull();
    });

    it("sends a completion notification only when the policy approves", async () => {
        dj.findFirst.mockResolvedValue(null);
        const active = makeJob({
            id: "active-1",
            status: "processing",
            lidarrRef: "dl-1",
            userId: "user-1",
            subject: "Radiohead - OK Computer",
            metadata: { artistId: "artist-1" },
        });
        dj.findMany.mockResolvedValue([active]);
        policyMock.mockResolvedValue({ shouldNotify: true, reason: "allowed" });

        const result = await simpleDownloadManager.onDownloadComplete("dl-1");

        expect(result.jobId).toBe("active-1");
        expect(policyMock).toHaveBeenCalledWith("active-1", "complete");
        expect(notifSvc.notifyDownloadComplete).toHaveBeenCalledWith(
            "user-1",
            "Radiohead - OK Computer",
            undefined,
            "artist-1"
        );
        // The notificationSent metadata write is a second downloadJob.update.
        const sentWrite = dj.update.mock.calls.find((c: any[]) =>
            c[0]?.data?.metadata?.notificationSent === true
        );
        expect(sentWrite).toBeDefined();
    });

    it("suppresses the notification when policy says no, but still completes the job", async () => {
        dj.findFirst.mockResolvedValue(null);
        const active = makeJob({ id: "active-1", lidarrRef: "dl-1", userId: "user-1" });
        dj.findMany.mockResolvedValue([active]);
        policyMock.mockResolvedValue({ shouldNotify: false, reason: "batched" });

        const result = await simpleDownloadManager.onDownloadComplete("dl-1");

        expect(result.jobId).toBe("active-1");
        expect(policyMock).toHaveBeenCalled();
        expect(notifSvc.notifyDownloadComplete).not.toHaveBeenCalled();
        expect(dj.update).toHaveBeenCalledTimes(1); // completion write only
    });

    it("returns an empty result and writes nothing when no active job matches", async () => {
        dj.findFirst.mockResolvedValue(null);
        dj.findMany.mockResolvedValue([]);

        const result = await simpleDownloadManager.onDownloadComplete("dl-1");

        expect(result.jobId).toBeUndefined();
        expect(dj.update).not.toHaveBeenCalled();
        expect(dj.updateMany).not.toHaveBeenCalled();
        expect(policyMock).not.toHaveBeenCalled();
    });

    it("marks name-matched duplicate active jobs complete via updateMany", async () => {
        dj.findFirst.mockResolvedValue(null);
        const primary = makeJob({
            id: "primary",
            lidarrRef: "dl-1",
            userId: "user-1",
            metadata: { artistName: "Radiohead", albumTitle: "OK Computer" },
        });
        const dup = makeJob({
            id: "dup",
            lidarrRef: null,
            userId: "user-1",
            metadata: { artistName: "Radiohead", albumTitle: "OK Computer" },
        });
        dj.findMany.mockResolvedValue([primary, dup]);

        const result = await simpleDownloadManager.onDownloadComplete("dl-1");

        expect(result.jobId).toBe("primary");
        expect(dj.updateMany).toHaveBeenCalledTimes(1);
        const um = dj.updateMany.mock.calls[0][0];
        expect(um.where.id.in).toEqual(["dup"]);
        expect(um.data.status).toBe("completed");
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// onImportFailed
// ═══════════════════════════════════════════════════════════════════════════

describe("onImportFailed", () => {
    it("records failure tracking metadata and clears lidarrRef for the next grab", async () => {
        const job = makeJob({
            id: "job-1",
            status: "processing",
            lidarrRef: "dl-1",
            metadata: { failureCount: 0, lidarrAttempts: 1 },
        });
        dj.findFirst.mockResolvedValue(job);

        const result = await simpleDownloadManager.onImportFailed(
            "dl-1",
            "unpack error",
            "mbid-1"
        );

        expect(result).toMatchObject({ retried: true, failed: false, jobId: "job-1" });
        expect(dj.update).toHaveBeenCalledTimes(1);
        const data = dj.update.mock.calls[0][0].data;
        expect(data.lidarrRef).toBeNull();
        expect(data.metadata.failureCount).toBe(1);
        expect(data.metadata.lidarrAttempts).toBe(2);
        expect(data.metadata.statusText).toBe("Lidarr #2");
        expect(data.metadata.lastError).toBe("unpack error");
        expect(data.metadata.previousDownloadIds).toContain("dl-1");
        expect(typeof data.metadata.lastFailureAt).toBe("string");
    });

    it("dedupes a repeated failure inside the 30s window (no update written)", async () => {
        const job = makeJob({
            id: "job-1",
            status: "processing",
            lidarrRef: "dl-1",
            metadata: { lastFailureAt: new Date(Date.now() - 10 * 1000).toISOString() },
        });
        dj.findFirst.mockResolvedValue(job);

        const result = await simpleDownloadManager.onImportFailed("dl-1", "boom");

        expect(result).toEqual({ retried: false, failed: false, jobId: "job-1" });
        expect(dj.update).not.toHaveBeenCalled();
    });

    it("returns retried:false when no processing job matches, without writing", async () => {
        dj.findFirst.mockResolvedValue(null);

        const result = await simpleDownloadManager.onImportFailed("dl-1", "boom");

        expect(result).toEqual({ retried: false, failed: false });
        expect(dj.update).not.toHaveBeenCalled();
    });

    it("tracks previousDownloadIds across distinct download ids without duplicating", async () => {
        const job = makeJob({
            id: "job-1",
            status: "processing",
            lidarrRef: "dl-1",
            metadata: { previousDownloadIds: ["dl-0"], failureCount: 1, lidarrAttempts: 1 },
            // lastFailureAt old enough to fall outside the dedup window
            // (metadata has no lastFailureAt here, so the window check is skipped)
        });
        dj.findFirst.mockResolvedValue(job);

        await simpleDownloadManager.onImportFailed("dl-2", "boom");

        const data = dj.update.mock.calls[0][0].data;
        expect(data.metadata.previousDownloadIds).toEqual(["dl-0", "dl-2"]);
        expect(data.metadata.failureCount).toBe(2);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// markStaleJobsAsFailed
// ═══════════════════════════════════════════════════════════════════════════

describe("markStaleJobsAsFailed", () => {
    it("batch-fails pending jobs older than the 10-minute pending timeout", async () => {
        const stalePending = makeJob({
            id: "pending-1",
            status: "pending",
            createdAt: new Date(Date.now() - 20 * MIN),
        });
        dj.findMany.mockResolvedValue([stalePending]);

        const result = await simpleDownloadManager.markStaleJobsAsFailed();

        expect(result).toBe(1);
        expect(dj.updateMany).toHaveBeenCalledTimes(1);
        const um = dj.updateMany.mock.calls[0][0];
        expect(um.where.id.in).toEqual(["pending-1"]);
        expect(um.data.status).toBe("failed");
        // No processing jobs → early return, no individual updates.
        expect(dj.update).not.toHaveBeenCalled();
    });

    it("leaves a fresh pending job alone", async () => {
        const freshPending = makeJob({
            id: "pending-1",
            status: "pending",
            createdAt: new Date(),
        });
        dj.findMany.mockResolvedValue([freshPending]);

        const result = await simpleDownloadManager.markStaleJobsAsFailed();

        expect(result).toBe(0);
        expect(dj.updateMany).not.toHaveBeenCalled();
        expect(dj.update).not.toHaveBeenCalled();
    });

    it("fails a processing job with no lidarrRef older than the 5-minute no-source timeout", async () => {
        const stale = makeJob({
            id: "proc-1",
            status: "processing",
            lidarrRef: null,
            createdAt: new Date(Date.now() - 20 * MIN),
            metadata: {},
        });
        dj.findMany.mockResolvedValue([stale]);

        const result = await simpleDownloadManager.markStaleJobsAsFailed();

        expect(result).toBe(1);
        expect(policyMock).toHaveBeenCalledWith("proc-1", "timeout");
        expect(dj.update).toHaveBeenCalledTimes(1);
        const arg = dj.update.mock.calls[0][0];
        expect(arg.where).toEqual({ id: "proc-1" });
        expect(arg.data.status).toBe("failed");
    });

    it("extends the timeout (not fails) a processing job still active in the Lidarr snapshot", async () => {
        const job = makeJob({
            id: "proc-1",
            status: "processing",
            lidarrRef: "dl-1",
            metadata: { startedAt: new Date(Date.now() - 20 * MIN).toISOString() },
        });
        dj.findMany.mockResolvedValue([job]);
        lidarrSvc.isDownloadActiveInSnapshot.mockReturnValue({ active: true, progress: 42 });
        const snapshot = makeSnapshot([]);

        const result = await simpleDownloadManager.markStaleJobsAsFailed(snapshot);

        expect(result).toBe(0);
        expect(lidarrSvc.isDownloadActiveInSnapshot).toHaveBeenCalledWith(snapshot, "dl-1");
        expect(dj.update).toHaveBeenCalledTimes(1);
        const data = dj.update.mock.calls[0][0].data;
        expect(data.metadata.extendedTimeout).toBe(true);
        // Extension must NOT set a terminal status.
        expect(data.status).toBeUndefined();
    });

    it("fails a processing job whose Lidarr download is gone from the snapshot and is past the 15-minute import timeout", async () => {
        const job = makeJob({
            id: "proc-1",
            status: "processing",
            lidarrRef: "dl-1",
            metadata: { startedAt: new Date(Date.now() - 20 * MIN).toISOString() },
        });
        dj.findMany.mockResolvedValue([job]);
        lidarrSvc.isDownloadActiveInSnapshot.mockReturnValue({ active: false });

        const result = await simpleDownloadManager.markStaleJobsAsFailed(makeSnapshot([]));

        expect(result).toBe(1);
        expect(dj.update).toHaveBeenCalledTimes(1);
        expect(dj.update.mock.calls[0][0].data.status).toBe("failed");
    });

    it("skips Soulseek-sourced jobs entirely", async () => {
        const slsk = makeJob({
            id: "proc-slsk",
            status: "processing",
            lidarrRef: "dl-1",
            createdAt: new Date(Date.now() - 60 * MIN),
            metadata: { source: "slskd", startedAt: new Date(Date.now() - 60 * MIN).toISOString() },
        });
        dj.findMany.mockResolvedValue([slsk]);

        const result = await simpleDownloadManager.markStaleJobsAsFailed(makeSnapshot([]));

        expect(result).toBe(0);
        expect(dj.update).not.toHaveBeenCalled();
        expect(dj.updateMany).not.toHaveBeenCalled();
    });

    it("merges a stale job as completed when a matching completed duplicate exists", async () => {
        const stale = makeJob({
            id: "proc-1",
            status: "processing",
            lidarrRef: null,
            createdAt: new Date(Date.now() - 20 * MIN),
            metadata: { artistName: "Radiohead", albumTitle: "OK Computer" },
        });
        const completedDup = makeJob({
            id: "done-1",
            status: "completed",
            metadata: { artistName: "Radiohead", albumTitle: "OK Computer" },
        });
        dj.findMany.mockResolvedValue([stale]);
        // completed-duplicate probe (id != proc-1, status completed)
        dj.findFirst.mockResolvedValue(completedDup);

        const result = await simpleDownloadManager.markStaleJobsAsFailed();

        expect(result).toBe(1);
        expect(dj.update).toHaveBeenCalledTimes(1);
        const arg = dj.update.mock.calls[0][0];
        expect(arg.where).toEqual({ id: "proc-1" });
        expect(arg.data.status).toBe("completed");
        expect(arg.data.metadata.mergedWithJob).toBe("done-1");
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// reconcileWithLidarr
// ═══════════════════════════════════════════════════════════════════════════

describe("reconcileWithLidarr", () => {
    it("returns reconciled:0 when there are no processing jobs", async () => {
        dj.findMany.mockResolvedValue([]);

        const result = await simpleDownloadManager.reconcileWithLidarr(makeSnapshot([]));

        expect(result.reconciled).toBe(0);
        expect(result.errors).toEqual([]);
        expect(lidarrSvc.isAlbumAvailableInSnapshot).not.toHaveBeenCalled();
    });

    it("skips reconciliation entirely when no snapshot is provided", async () => {
        dj.findMany.mockResolvedValue([makeJob({ id: "proc-1", targetMbid: "mbid-1" })]);

        const result = await simpleDownloadManager.reconcileWithLidarr();

        expect(result.reconciled).toBe(0);
        expect(lidarrSvc.isAlbumAvailableInSnapshot).not.toHaveBeenCalled();
        expect(dj.updateMany).not.toHaveBeenCalled();
    });

    it("completes a processing job whose album is available in the snapshot (by MBID)", async () => {
        const job = makeJob({ id: "proc-1", targetMbid: "mbid-1" });
        dj.findMany.mockResolvedValue([job]);
        lidarrSvc.isAlbumAvailableInSnapshot.mockReturnValue(true);

        const result = await simpleDownloadManager.reconcileWithLidarr(makeSnapshot([]));

        expect(result.reconciled).toBe(1);
        expect(dj.updateMany).toHaveBeenCalledTimes(1);
        const um = dj.updateMany.mock.calls[0][0];
        expect(um.where.id.in).toEqual(["proc-1"]);
        expect(um.data.status).toBe("completed");
    });

    it("falls back to parsing the subject ('Artist - Album') when metadata is absent", async () => {
        const job = makeJob({
            id: "proc-1",
            targetMbid: null,
            metadata: {},
            subject: "Radiohead - OK Computer",
        });
        dj.findMany.mockResolvedValue([job]);
        // Only the subject-parsed lookup (artist + album provided) succeeds.
        lidarrSvc.isAlbumAvailableInSnapshot.mockImplementation(
            (_s: any, mbid?: string, artist?: string, album?: string) =>
                Boolean(artist && album)
        );

        const result = await simpleDownloadManager.reconcileWithLidarr(makeSnapshot([]));

        expect(result.reconciled).toBe(1);
        // The subject-derived lookup used the parsed artist/album.
        const subjectCall = lidarrSvc.isAlbumAvailableInSnapshot.mock.calls.find(
            (c: any[]) => c[2] === "Radiohead" && c[3] === "OK Computer"
        );
        expect(subjectCall).toBeDefined();
        expect(dj.updateMany).toHaveBeenCalledTimes(1);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// syncWithLidarrQueue
// ═══════════════════════════════════════════════════════════════════════════

describe("syncWithLidarrQueue", () => {
    it("returns cancelled:0 when there are no processing jobs with a lidarrRef", async () => {
        dj.findMany.mockResolvedValue([]);

        const result = await simpleDownloadManager.syncWithLidarrQueue(makeSnapshot([]));

        expect(result.cancelled).toBe(0);
        expect(dj.update).not.toHaveBeenCalled();
    });

    it("skips the sync when no snapshot is provided", async () => {
        dj.findMany.mockResolvedValue([makeJob({ id: "proc-1", lidarrRef: "dl-1" })]);

        const result = await simpleDownloadManager.syncWithLidarrQueue();

        expect(result.cancelled).toBe(0);
        expect(dj.update).not.toHaveBeenCalled();
    });

    it("resets the missing counter when the download reappears in the queue", async () => {
        const job = makeJob({
            id: "proc-1",
            lidarrRef: "dl-1",
            metadata: { queueSyncMissingCount: 2 },
        });
        dj.findMany.mockResolvedValue([job]);
        const snapshot = makeSnapshot([{ downloadId: "dl-1", status: "downloading" }]);

        const result = await simpleDownloadManager.syncWithLidarrQueue(snapshot);

        expect(result.cancelled).toBe(0);
        expect(dj.update).toHaveBeenCalledTimes(1);
        const data = dj.update.mock.calls[0][0].data;
        expect(data.metadata.queueSyncMissingCount).toBe(0);
        expect(data.metadata.lastQueueSyncFound).toEqual(expect.any(String));
    });

    it("increments the missing counter (grace period) while under 3 misses", async () => {
        const job = makeJob({ id: "proc-1", lidarrRef: "dl-1", metadata: {} });
        dj.findMany.mockResolvedValue([job]);
        const snapshot = makeSnapshot([]); // dl-1 absent

        const result = await simpleDownloadManager.syncWithLidarrQueue(snapshot);

        expect(result.cancelled).toBe(0);
        expect(dj.update).toHaveBeenCalledTimes(1);
        expect(dj.update.mock.calls[0][0].data.metadata.queueSyncMissingCount).toBe(1);
    });

    it("fails the job after 3 misses with no replacement and the album unavailable", async () => {
        const job = makeJob({
            id: "proc-1",
            lidarrRef: "dl-1",
            metadata: { queueSyncMissingCount: 2 },
        });
        dj.findMany.mockResolvedValue([job]);
        const snapshot = makeSnapshot([]); // dl-1 absent, no replacement
        lidarrSvc.isAlbumAvailableInSnapshot.mockReturnValue(false);

        const result = await simpleDownloadManager.syncWithLidarrQueue(snapshot);

        expect(result.cancelled).toBe(1);
        expect(dj.update).toHaveBeenCalledTimes(1);
        const data = dj.update.mock.calls[0][0].data;
        expect(data.status).toBe("failed");
        expect(data.lidarrRef).toBeNull();
        expect(data.metadata.queueSyncCancelled).toBe(true);
    });

    it("re-points lidarrRef to a replacement download found in the queue by title", async () => {
        const job = makeJob({
            id: "proc-1",
            lidarrRef: "dl-1",
            metadata: {
                queueSyncMissingCount: 2,
                artistName: "Radiohead",
                albumTitle: "OK Computer",
            },
        });
        dj.findMany.mockResolvedValue([job]);
        const snapshot = makeSnapshot([
            { downloadId: "dl-2", title: "Radiohead - OK Computer", status: "downloading" },
        ]);

        const result = await simpleDownloadManager.syncWithLidarrQueue(snapshot);

        expect(result.cancelled).toBe(0);
        expect(dj.update).toHaveBeenCalledTimes(1);
        const data = dj.update.mock.calls[0][0].data;
        expect(data.lidarrRef).toBe("dl-2");
        expect(data.metadata.replacementDetected).toBe(true);
        expect(data.metadata.previousDownloadId).toBe("dl-1");
        expect(data.metadata.queueSyncMissingCount).toBe(0);
    });

    it("completes the job (and counts it cancelled) when the album is already available after 3 misses", async () => {
        const job = makeJob({
            id: "proc-1",
            lidarrRef: "dl-1",
            metadata: {
                queueSyncMissingCount: 2,
                artistName: "Radiohead",
                albumTitle: "OK Computer",
            },
        });
        dj.findMany.mockResolvedValue([job]);
        const snapshot = makeSnapshot([]); // dl-1 absent, no queue replacement
        lidarrSvc.isAlbumAvailableInSnapshot.mockReturnValue(true);

        const result = await simpleDownloadManager.syncWithLidarrQueue(snapshot);

        expect(result.cancelled).toBe(1);
        expect(dj.update).toHaveBeenCalledTimes(1);
        const data = dj.update.mock.calls[0][0].data;
        expect(data.status).toBe("completed");
        expect(data.metadata.queueSyncCompleted).toBe(true);
    });
});