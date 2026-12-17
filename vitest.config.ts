import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Database-backed tests (PGlite) run in parallel and can take a few seconds each.
    testTimeout: 30_000,
    hookTimeout: 60_000,
    globalSetup: ["./vitest.global.ts"],
    setupFiles: ["./vitest.setup.ts"],
    // Other copies of the repository (assistants' worktrees) are not this checkout's tests.
    exclude: [...configDefaults.exclude, ".claude/**"],
    // Many tests start real apps, shells and engines: on an ordinary laptop more files at once than this
    // turn into time-outs that say nothing about the code.
    maxWorkers: 4,
  },
});
