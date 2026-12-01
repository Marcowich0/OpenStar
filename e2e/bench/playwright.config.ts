import { defineConfig } from "@playwright/test";

// The Direct link benchmark (scripts/bench-direct-link.sh); never part of
// `just e2e`.
export default defineConfig({
  testDir: ".",
  testMatch: "*.bench.ts",
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  outputDir: "../test-results/bench",
  use: { baseURL: process.env.OPENSTAR_E2E_BASE_URL },
});
