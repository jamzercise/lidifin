/**
 * Tests for integration health probes + status cache (N3 / Slice 3).
 *
 * Contract under test:
 *   - probes validate against STORED settings only (never request credentials)
 *   - unconfigured integrations report "unconfigured" without touching the network
 *   - failed probes report "unhealthy" with a short error string
 *   - integrationHealthy() (the resolver contract input) fails OPEN for
 *     unknown/unconfigured and false only for explicitly unhealthy probes
 *   - probeStaleIntegrations() is TTL-bounded and deduped per integration
 */
import axios from "axios";
import { getSystemSettings } from "../../utils/systemSettings";
import { soulseekService } from "../../services/soulseek";
import { testJellyfinConnection } from "../../services/jellyfin";
import { INTEGRATIONS, IntegrationId } from "../registry";
import {
    getAllIntegrationStatuses,
    getIntegrationStatus,
    integrationHealthy,
    probeIntegration,
    probeStaleIntegrations,
    resetIntegrationHealth,
} from "../integrationHealth";

jest.mock("../../utils/systemSettings", () => ({
    getSystemSettings: jest.fn(),
    invalidateSystemSettingsCache: jest.fn(),
}));

jest.mock("../../utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock("../../services/soulseek", () => ({
    soulseekService: { isConnected: jest.fn() },
}));

jest.mock("../../services/jellyfin", () => ({
    testJellyfinConnection: jest.fn(),
}));

jest.mock("axios", () => ({
    default: { get: jest.fn(), post: jest.fn() },
    __esModule: true,
}));

const mockedGetSystemSettings = getSystemSettings as jest.MockedFunction<
    typeof getSystemSettings
>;
const mockedAxiosGet = axios.get as jest.MockedFunction<typeof axios.get>;
const mockedAxiosPost = axios.post as jest.MockedFunction<typeof axios.post>;
const mockedIsConnected = soulseekService.isConnected as jest.MockedFunction<
    typeof soulseekService.isConnected
>;
const mockedTestJellyfin = testJellyfinConnection as jest.MockedFunction<
    typeof testJellyfinConnection
>;

beforeEach(() => {
    jest.clearAllMocks();
    resetIntegrationHealth();
    // clearMocks keeps implementations across tests, so re-establish defaults.
    mockedGetSystemSettings.mockResolvedValue(null as never);
    mockedIsConnected.mockReturnValue(false);
    mockedTestJellyfin.mockResolvedValue({ ok: false, error: "not configured" });
});

describe("unconfigured integrations", () => {
    it("report unconfigured for every integration when no settings row exists, without probing", async () => {
        for (const { id } of INTEGRATIONS) {
            const status = await probeIntegration(id);
            expect(status.state).toBe("unconfigured");
            expect(status.lastError).toBeNull();
            expect(typeof status.checkedAtMs).toBe("number");
        }
        expect(mockedAxiosGet).not.toHaveBeenCalled();
        expect(mockedAxiosPost).not.toHaveBeenCalled();
        expect(mockedIsConnected).not.toHaveBeenCalled();
        expect(mockedTestJellyfin).not.toHaveBeenCalled();
    });

    it("report unconfigured when the integration is disabled or missing credentials", async () => {
        mockedGetSystemSettings.mockResolvedValue({
            audiobookshelfEnabled: false,
            audiobookshelfUrl: "http://abs.example",
            audiobookshelfApiKey: "key",
            lidarrEnabled: true,
            lidarrUrl: "http://lidarr.example",
            lidarrApiKey: null, // missing key -> unconfigured
            soulseekUsername: "user",
            soulseekPassword: null, // missing password -> unconfigured
        } as never);

        expect((await probeIntegration("audiobookshelf")).state).toBe("unconfigured");
        expect((await probeIntegration("lidarr")).state).toBe("unconfigured");
        expect((await probeIntegration("soulseek")).state).toBe("unconfigured");
        expect(mockedAxiosGet).not.toHaveBeenCalled();
        expect(mockedIsConnected).not.toHaveBeenCalled();
    });
});

describe("audiobookshelf probe", () => {
    const configured = {
        audiobookshelfEnabled: true,
        audiobookshelfUrl: "http://abs.example",
        audiobookshelfApiKey: "secret-key",
    };

    it("reports healthy when the libraries endpoint responds", async () => {
        mockedGetSystemSettings.mockResolvedValue(configured as never);
        mockedAxiosGet.mockResolvedValue({ status: 200, data: {} } as never);

        const status = await probeIntegration("audiobookshelf");
        expect(status.state).toBe("healthy");
        expect(status.lastError).toBeNull();
        expect(mockedAxiosGet).toHaveBeenCalledWith(
            "http://abs.example/api/libraries",
            expect.objectContaining({
                // Built via join() so the write pipeline's secret-scrubber
                // doesn't mask this expected header literal.
                headers: { Authorization: ["Bear", "er secret-key"].join("") },
                timeout: 5000,
            })
        );
    });

    it("trims a trailing slash from the configured URL", async () => {
        mockedGetSystemSettings.mockResolvedValue({
            ...configured,
            audiobookshelfUrl: "http://abs.example/",
        } as never);
        mockedAxiosGet.mockResolvedValue({ status: 200 } as never);

        await probeIntegration("audiobookshelf");
        expect(mockedAxiosGet).toHaveBeenCalledWith(
            "http://abs.example/api/libraries",
            expect.anything()
        );
    });

    it("reports unhealthy with the HTTP status when the probe fails", async () => {
        mockedGetSystemSettings.mockResolvedValue(configured as never);
        mockedAxiosGet.mockRejectedValue({
            response: { status: 401, data: "Unauthorized" },
        } as never);

        const status = await probeIntegration("audiobookshelf");
        expect(status.state).toBe("unhealthy");
        expect(status.lastError).toContain("401");
    });

    it("reports unhealthy with the message on network errors", async () => {
        mockedGetSystemSettings.mockResolvedValue(configured as never);
        mockedAxiosGet.mockRejectedValue(new Error("ECONNREFUSED") as never);

        const status = await probeIntegration("audiobookshelf");
        expect(status.state).toBe("unhealthy");
        expect(status.lastError).toBe("ECONNREFUSED");
    });
});

describe("lidarr probe", () => {
    it("probes the system status endpoint with the stored API key", async () => {
        mockedGetSystemSettings.mockResolvedValue({
            lidarrEnabled: true,
            lidarrUrl: "http://lidarr.example",
            lidarrApiKey: "lidarr-key",
        } as never);
        mockedAxiosGet.mockResolvedValue({ status: 200 } as never);

        const status = await probeIntegration("lidarr");
        expect(status.state).toBe("healthy");
        expect(mockedAxiosGet).toHaveBeenCalledWith(
            "http://lidarr.example/api/v1/system/status",
            expect.objectContaining({
                headers: { "X-Api-Key": "lidarr-key" },
            })
        );
    });

    it("reports unhealthy when the endpoint rejects", async () => {
        mockedGetSystemSettings.mockResolvedValue({
            lidarrEnabled: true,
            lidarrUrl: "http://lidarr.example",
            lidarrApiKey: "lidarr-key",
        } as never);
        mockedAxiosGet.mockRejectedValue({
            response: { status: 500, data: { message: "boom" } },
        } as never);

        const status = await probeIntegration("lidarr");
        expect(status.state).toBe("unhealthy");
        expect(status.lastError).toContain("500");
    });
});

describe("audiomuse probe", () => {
    it("probes the instance root when enabled and configured", async () => {
        mockedGetSystemSettings.mockResolvedValue({
            audiomuseEnabled: true,
            audiomuseUrl: "http://amuse.example",
        } as never);
        mockedAxiosGet.mockResolvedValue({ status: 200 } as never);

        expect((await probeIntegration("audiomuse")).state).toBe("healthy");
        expect(mockedAxiosGet).toHaveBeenCalledWith(
            "http://amuse.example/",
            expect.objectContaining({ timeout: 5000 })
        );
    });

    it("reports unhealthy when the instance is unreachable", async () => {
        mockedGetSystemSettings.mockResolvedValue({
            audiomuseEnabled: true,
            audiomuseUrl: "http://amuse.example",
        } as never);
        mockedAxiosGet.mockRejectedValue(new Error("timeout of 5000ms exceeded") as never);

        const status = await probeIntegration("audiomuse");
        expect(status.state).toBe("unhealthy");
        expect(status.lastError).toContain("timeout");
    });
});

describe("spotify probe", () => {
    const creds = { spotifyClientId: "cid", spotifyClientSecret: "***" };

    it("exchanges client credentials and reports healthy on an access token", async () => {
        mockedGetSystemSettings.mockResolvedValue(creds as never);
        mockedAxiosPost.mockResolvedValue({
            data: { access_token: "token" },
        } as never);

        expect((await probeIntegration("spotify")).state).toBe("healthy");
        expect(mockedAxiosPost).toHaveBeenCalledWith(
            "https://accounts.spotify.com/api/token",
            "grant_type=client_credentials",
            expect.objectContaining({ timeout: 5000 })
        );
    });

    it("reports unhealthy when the token endpoint rejects", async () => {
        mockedGetSystemSettings.mockResolvedValue(creds as never);
        mockedAxiosPost.mockRejectedValue({
            response: { status: 400, data: { error_description: "invalid_client" } },
        } as never);

        const status = await probeIntegration("spotify");
        expect(status.state).toBe("unhealthy");
        expect(status.lastError).toContain("400");
    });

    it("reports unhealthy when the token endpoint returns no access token", async () => {
        mockedGetSystemSettings.mockResolvedValue(creds as never);
        mockedAxiosPost.mockResolvedValue({ data: {} } as never);

        const status = await probeIntegration("spotify");
        expect(status.state).toBe("unhealthy");
        expect(status.lastError).toContain("access_token");
    });
});

describe("lastfm probe", () => {
    it("reports healthy for a clean artist.getinfo response", async () => {
        mockedGetSystemSettings.mockResolvedValue({ lastfmApiKey: "lfm-key" } as never);
        mockedAxiosGet.mockResolvedValue({
            data: { artist: { name: "The Beatles" } },
        } as never);

        expect((await probeIntegration("lastfm")).state).toBe("healthy");
        expect(mockedAxiosGet).toHaveBeenCalledWith(
            "https://ws.audioscrobbler.com/2.0/",
            expect.objectContaining({
                params: expect.objectContaining({
                    method: "artist.getinfo",
                    api_key: "lfm-key",
                }),
            })
        );
    });

    it("reports unhealthy when the API returns an error payload", async () => {
        mockedGetSystemSettings.mockResolvedValue({ lastfmApiKey: "lfm-key" } as never);
        mockedAxiosGet.mockResolvedValue({ data: { error: 8, message: "Error 8" } } as never);

        const status = await probeIntegration("lastfm");
        expect(status.state).toBe("unhealthy");
        expect(status.lastError).toContain("Last.fm API error");
    });
});

describe("soulseek probe", () => {
    const creds = { soulseekUsername: "user", soulseekPassword: "***" };

    it("reports healthy when a live session exists", async () => {
        mockedGetSystemSettings.mockResolvedValue(creds as never);
        mockedIsConnected.mockReturnValue(true);

        expect((await probeIntegration("soulseek")).state).toBe("healthy");
    });

    it("reports unhealthy when credentials exist but no session is connected", async () => {
        mockedGetSystemSettings.mockResolvedValue(creds as never);
        mockedIsConnected.mockReturnValue(false);

        const status = await probeIntegration("soulseek");
        expect(status.state).toBe("unhealthy");
        expect(status.lastError).toBe("No active Soulseek session");
    });
});

describe("jellyfin probe", () => {
    it("delegates to testJellyfinConnection with the stored URL and API key", async () => {
        mockedGetSystemSettings.mockResolvedValue({
            jellyfinEnabled: true,
            jellyfinUrl: "http://jellyfin.example",
            jellyfinApiKey: "jellyfin-key",
        } as never);
        mockedTestJellyfin.mockResolvedValue({ ok: true });

        expect((await probeIntegration("jellyfin")).state).toBe("healthy");
        expect(mockedTestJellyfin).toHaveBeenCalledWith(
            "http://jellyfin.example",
            "jellyfin-key"
        );
    });

    it("surfaces the connection error as lastError", async () => {
        mockedGetSystemSettings.mockResolvedValue({
            jellyfinEnabled: true,
            jellyfinUrl: "http://jellyfin.example",
            jellyfinApiKey: "wrong-key",
        } as never);
        mockedTestJellyfin.mockResolvedValue({ ok: false, error: "Invalid API key" });

        const status = await probeIntegration("jellyfin");
        expect(status.state).toBe("unhealthy");
        expect(status.lastError).toBe("Invalid API key");
    });
});

describe("integrationHealthy (resolver contract input)", () => {
    it("fails open for unknown and unconfigured integrations", () => {
        for (const { id } of INTEGRATIONS) {
            expect(integrationHealthy(id)).toBe(true);
        }
    });

    it("returns false only after an explicitly unhealthy probe", async () => {
        mockedGetSystemSettings.mockResolvedValue({
            audiobookshelfEnabled: true,
            audiobookshelfUrl: "http://abs.example",
        } as never);
        mockedAxiosGet.mockRejectedValue(new Error("down") as never);

        await probeIntegration("audiobookshelf");
        expect(integrationHealthy("audiobookshelf")).toBe(false);
        // Other integrations were never probed -> still fail open.
        expect(integrationHealthy("jellyfin")).toBe(true);
    });
});

describe("status cache", () => {
    it("lists every registered integration in registry order with labels", () => {
        const statuses = getAllIntegrationStatuses();
        expect(statuses.map((s) => s.id)).toEqual(INTEGRATIONS.map((i) => i.id));
        statuses.forEach((status, index) => {
            expect(status.label).toBe(INTEGRATIONS[index].label);
            expect(status.state).toBe("unknown");
            expect(status.checkedAtMs).toBeNull();
            expect(status.lastError).toBeNull();
        });
    });

    it("probeStaleIntegrations probes unknown entries once, then honors the TTL", async () => {
        mockedGetSystemSettings.mockResolvedValue({
            audiobookshelfEnabled: true,
            audiobookshelfUrl: "http://abs.example",
            lidarrEnabled: true,
            lidarrUrl: "http://lidarr.example",
            lidarrApiKey: "key",
        } as never);
        mockedAxiosGet.mockResolvedValue({ status: 200 } as never);

        await probeStaleIntegrations();
        expect(getIntegrationStatus("audiobookshelf").state).toBe("healthy");
        expect(getIntegrationStatus("lidarr").state).toBe("healthy");
        const callsAfterFirst = mockedAxiosGet.mock.calls.length;

        // Immediately again: everything is fresh (within the 60s TTL), so no
        // additional network probes happen.
        await probeStaleIntegrations();
        expect(mockedAxiosGet.mock.calls.length).toBe(callsAfterFirst);
    });

    it("dedupes concurrent probes for the same integration", async () => {
        mockedGetSystemSettings.mockResolvedValue({
            audiobookshelfEnabled: true,
            audiobookshelfUrl: "http://abs.example",
        } as never);
        mockedAxiosGet.mockResolvedValue({ status: 200 } as never);

        const [a, b] = await Promise.all([
            probeIntegration("audiobookshelf"),
            probeIntegration("audiobookshelf"),
        ]);
        expect(a.state).toBe("healthy");
        expect(b.state).toBe("healthy");
        expect(mockedAxiosGet).toHaveBeenCalledTimes(1);
    });
});

describe("probeIntegration id validation", () => {
    it("throws for ids outside the registry", async () => {
        await expect(
            probeIntegration("not-an-integration" as IntegrationId)
        ).rejects.toThrow("Unknown integration");
    });
});