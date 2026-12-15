import { defineConfig, mergeConfig } from "vitest/config";
import base from "../vitest.config.ts";

export default mergeConfig(base, defineConfig({
  test: {
    allowOnly: false,
    reporters: ["default", {
      onTestRunEnd(modules) {
        for (const file of modules) {
          for (const test of file.children.allTests()) {
            const { state } = test.result();
            if (state === "skipped" || state === "pending") {
              console.error(`Full validation requires every test to run: ${file.moduleId} > ${test.fullName} (${state})`);
              process.exitCode = 1;
            }
          }
        }
      },
    }],
  },
}));
