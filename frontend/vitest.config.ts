import { defineConfig } from "vitest/config";

export default defineConfig({
    test: {
        // Frontend unit tests live next to the code they test (lib/**).
        // E2E specs (tests/e2e/**) run under Playwright, not vitest.
        include: ["lib/**/*.test.ts"],
        environment: "node",
    },
});