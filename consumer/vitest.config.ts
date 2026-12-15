import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react-swc";

// Dates in tests are written in UTC; pin it so bare `vitest` matches `npm test`
process.env.TZ = "UTC";

// A shard sees a part of the tests, so its coverage is partial: the thresholds are checked when the shards are merged
// (`vitest --merge-reports --coverage`), never on one shard (CI runs the tests in shards).
const partialRun = process.argv.some((arg) => arg.startsWith("--shard"));

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    // Two files at a time everywhere (CI used one; its runners have more than one core and the tests are written for two)
    maxWorkers: 2,
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    css: false,
    restoreMocks: true,
    env: { VITE_API_BASE_URL: "http://api.test/api/v1" },
    testTimeout: 15000,
    coverage: {
      provider: "v8",
      thresholds: partialRun
        ? undefined
        : {
        lines: 50,
        "src/pages/returns/**": { lines: 70 },
        "src/pages/partial-payments/**": { lines: 70 },
        "src/pages/pos/**": { lines: 70 },
        "src/pages/add-sales/**": { lines: 70 },
        "src/utils/calculate-totals.utils.ts": {
          lines: 100,
          branches: 100,
          functions: 100,
          statements: 100,
        },
        "src/utils/sale-item.utils.ts": {
          lines: 100,
          branches: 100,
          functions: 100,
          statements: 100,
        },
        "src/utils/promotion-validation.ts": {
          lines: 100,
          branches: 95,
          functions: 100,
          statements: 100,
        },
        "src/utils/promotion-helpers.utils.ts": { lines: 95, branches: 90 },
        "src/utils/formatters.ts": { lines: 100, branches: 100 },
        "src/api/**": { lines: 90, functions: 90 },
        "src/stores/**": { lines: 90, functions: 90 },
        "src/hooks/**": { lines: 80 },
        "src/components/Require*.tsx": {
          lines: 100,
          branches: 100,
          functions: 100,
          statements: 100,
        },
      },
      include: ["src/**/*.{ts,tsx}"],
      exclude: [
        "src/**/*.test.{ts,tsx}",
        "src/test/**",
        "src/main.tsx",
        "src/vite-env.d.ts",
        "src/swUpdate.ts",
      ],
      reporter: ["text-summary", "html", "json-summary", "json"],
    },
  },
});
