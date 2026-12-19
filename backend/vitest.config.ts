import { defineConfig } from "vitest/config";

// Integration tests hit the running API (docker compose up). They share one DB,
// so files and tests run one after another; each test starts from POST /demo/reset.
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
