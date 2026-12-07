#!/usr/bin/env node
import { tryFastPath } from "axi-sdk-js/fast-path";
import { packageInfo } from "../lib/version.js";

const argv = process.argv.slice(2);

if (!tryFastPath(argv, { version: packageInfo().version })) {
  const { runCli } = await import("../cli.js");
  process.exitCode = await runCli({
    argv,
    env: process.env,
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
  });
}
