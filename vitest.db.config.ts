import { defineConfig } from "vitest/config";

// Database tests: run against a disposable PostgreSQL (see tests/db/README.md).
export default defineConfig({
  test: {
    include: ["tests/db/**/*.test.ts"],
    environment: "node",
    globalSetup: ["tests/db/global-setup.ts"],
    fileParallelism: false,
    testTimeout: 20000,
  },
});
