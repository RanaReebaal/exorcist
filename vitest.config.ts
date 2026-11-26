import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Run tests from all packages
    include: ["packages/*/test/**/*.test.ts", "packages/*/src/**/*.test.ts"],
    environment: "node",
    // better-sqlite3 is a native module that crashes vitest worker threads ("Worker exited unexpectedly"), so use child processes.
    pool: "forks",
    // On Windows, "forks" alone was not enough: the same "Worker exited unexpectedly" error still appeared when
    // test files ran in parallel, so run test files one at a time (same as `vitest run --no-file-parallelism`).
    fileParallelism: false,
    // Use the per-package tsconfig.test.json for server tests
    typecheck: {
      tsconfig: "./packages/server/tsconfig.test.json",
    },
    coverage: {
      provider: "v8",
      include: ["packages/*/src/**/*.ts"],
      exclude: ["**/*.test.ts", "**/dist/**"],
    },
  },
});
