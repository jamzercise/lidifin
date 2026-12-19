/**
 * GET /podcasts/:podcastId/episodes/:episodeId/progress
 *
 * Server-authoritative resume lookup for podcast episodes (N2 position
 * persistence). The frontend PositionController resumes from this endpoint
 * instead of trusting in-memory queue objects.
 */
import express from "express";
import { registerPodcastEpisodeRoutes } from "../episodeRoutes";

jest.mock("../../../utils/db", () => ({
    prisma: {
        podcastProgress: {
            findUnique: jest.fn(),
        },
    },
}));

jest.mock("../../../utils/logger", () => ({
    logger: {
        debug: jest.fn(),
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
    },
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { prisma } = require("../../../utils/db");

const mockFindUnique = prisma.podcastProgress.findUnique as jest.Mock;

interface HttpResult {
    status: number;
    body: any;
}

async function getProgress(path: string): Promise<HttpResult> {
    const app = express();
    app.use(express.json());
    // Stand in for the auth middleware: handlers read req.user.
    app.use((req, _res, next) => {
        (req as any).user = { id: "user-1", username: "tester" };
        next();
    });
    const router = express.Router();
    registerPodcastEpisodeRoutes(router);
    app.use("/podcasts", router);

    const server = app.listen(0);
    try {
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("no port");
        const res = await fetch(`http://127.0.0.1:${address.port}/podcasts${path}`);
        const body = await res.json().catch(() => null);
        return { status: res.status, body };
    } finally {
        server.close();
    }
}

describe("GET /podcasts/:podcastId/episodes/:episodeId/progress", () => {
    beforeEach(() => {
        mockFindUnique.mockReset();
    });

    it("returns the stored progress for the authenticated user", async () => {
        mockFindUnique.mockResolvedValue({
            currentTime: 60.5,
            duration: 3600,
            isFinished: false,
        });

        const { status, body } = await getProgress("/pod-1/episodes/ep-1/progress");

        expect(status).toBe(200);
        expect(body).toMatchObject({ currentTime: 60.5, duration: 3600, isFinished: false });
        expect(mockFindUnique).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({
                    userId_episodeId: { userId: "user-1", episodeId: "ep-1" },
                }),
            })
        );
    });

    it("404s when no progress record exists", async () => {
        mockFindUnique.mockResolvedValue(null);

        const { status } = await getProgress("/pod-1/episodes/ep-1/progress");

        expect(status).toBe(404);
    });

    it("500s when the lookup fails", async () => {
        mockFindUnique.mockRejectedValue(new Error("db down"));

        const { status } = await getProgress("/pod-1/episodes/ep-1/progress");

        expect(status).toBe(500);
    });
});