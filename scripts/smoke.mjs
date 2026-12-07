import { spawnSync } from "node:child_process";

function check(args, expectedStatus) {
  const result = spawnSync(
    process.execPath,
    ["scripts/isolated-run.mjs", "node", "dist/bin/az-axi.js", ...args],
    {
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
    },
  );
  if (result.error) throw result.error;
  if (result.status !== expectedStatus) {
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    process.stderr.write(
      `smoke check failed: az-axi ${args.join(" ")} exited ${result.status}, expected ${expectedStatus}\n`,
    );
    process.exit(1);
  }
}

check(["definitely-not-a-command"], 2);
