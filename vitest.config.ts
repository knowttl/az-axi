import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: configDefaults.include.map((pattern) => `{test,src}/${pattern}`),
    maxWorkers: 2,
    setupFiles: [fileURLToPath(new URL("./scripts/loopback-only.mjs", import.meta.url))],
  },
});
