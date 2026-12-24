import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: configDefaults.include.map((pattern) => `{test,src}/${pattern}`),
    maxWorkers: 2,
    setupFiles: ["./scripts/loopback-only.mjs"],
  },
});
