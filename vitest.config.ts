import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Run tests from all packages
    include: ["packages/*/test/**/*.test.ts", "packages/*/src/**/*.test.ts"],
    environment: "node",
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
