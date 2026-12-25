import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      { test: { name: "unit", include: ["test/unit/**/*.test.ts", "test/property/**/*.test.ts", "domains/*/test/unit/**/*.test.ts", "apps/crawler/test/**/*.test.mjs"] } },
      {
        test: {
          name: "db",
          include: ["test/db/**/*.test.ts", "domains/*/test/db/**/*.test.ts", "apps/test/db/**/*.test.ts"],
          globalSetup: ["test/db/global-setup.ts"],
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
      {
        test: {
          name: "chaos",
          include: ["test/chaos/**/*.test.ts"],
          globalSetup: ["test/db/global-setup.ts"],
          testTimeout: 120_000,
          hookTimeout: 120_000,
          // Timing-sensitive (leases, signals): one file at a time.
          fileParallelism: false,
        },
      },
    ],
  },
});
