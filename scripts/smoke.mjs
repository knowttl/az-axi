import { spawnSync } from "node:child_process";

function check(args, expectedStatus, inheritStdout = false) {
  const result = spawnSync(
    process.execPath,
    ["scripts/isolated-run.mjs", "node", "dist/bin/az-axi.js", ...args],
    {
      stdio: inheritStdout ? "inherit" : ["ignore", "pipe", "pipe"],
      encoding: inheritStdout ? undefined : "utf8",
    },
  );
  if (result.error) throw result.error;
  if (result.status !== expectedStatus) {
    if (!inheritStdout) {
      if (result.stdout) process.stdout.write(result.stdout);
      if (result.stderr) process.stderr.write(result.stderr);
    }
    process.stderr.write(
      `smoke check failed: az-axi ${args.join(" ")} exited ${result.status}, expected ${expectedStatus}\n`,
    );
    process.exit(1);
  }
}

check(["--version"], 0, true);
check(["--help"], 0);
// Unknown command should exit 2 (AXI principle 6)
check(["definitely-not-a-command"], 2);
