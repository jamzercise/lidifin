/**
 * Tests for the featureGate middleware (N1 server-side enforcement).
 */
import { Request, Response, NextFunction } from "express";
import { isFeatureEnabled } from "../resolver";
import { featureGate } from "../middleware";

jest.mock("../resolver", () => ({
    isFeatureEnabled: jest.fn(),
}));

const mockedIsFeatureEnabled = isFeatureEnabled as jest.MockedFunction<
    typeof isFeatureEnabled
>;

function mockRes() {
    const res = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn().mockReturnThis(),
    };
    return res as unknown as Response & {
        status: jest.Mock;
        json: jest.Mock;
    };
}

beforeEach(() => {
    jest.clearAllMocks();
});

describe("featureGate", () => {
    it("calls next() when the feature is enabled", async () => {
        mockedIsFeatureEnabled.mockResolvedValue(true);
        const next = jest.fn() as unknown as NextFunction;
        const gate = featureGate("podcasts");

        await gate({} as Request, mockRes(), next);

        expect(next).toHaveBeenCalledTimes(1);
    });

    it("returns 404 when the feature is disabled", async () => {
        mockedIsFeatureEnabled.mockResolvedValue(false);
        const next = jest.fn() as unknown as NextFunction;
        const res = mockRes();
        const gate = featureGate("podcasts");

        await gate({} as Request, res, next);

        expect(next).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(404);
        expect(res.json).toHaveBeenCalledWith({
            error: "podcasts feature is disabled",
        });
    });

    it("rejects unregistered feature ids at construction time", () => {
        expect(() => featureGate("not-a-feature" as never)).toThrow(
            /unknown feature/i
        );
    });
});