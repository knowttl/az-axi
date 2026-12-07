import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

function check(spawn, args, expectedStatus) {
  const result = spawn(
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

export function runSmoke(spawn = spawnSync) {
  check(spawn, ["definitely-not-a-command"], 2);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) runSmoke();
