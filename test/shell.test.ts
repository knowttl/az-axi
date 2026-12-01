import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { run } from "../src/commands/api.js";
import { enforceGates } from "../src/lib/gates.js";
import { formatFlagValue } from "../src/lib/shell.js";
import { parseArgs } from "../src/lib/args.js";
import { routeArgv } from "../src/lib/router.js";
import { json, useOfflineHttp } from "./offlineHttp.js";

const { fetchMock, requests } = useOfflineHttp();
const NEXT = "https://management.azure.com/next?api-version=1";

function argumentsOf(shell: string, command: string): string[] {
  return execFileSync(shell, ["-s"], { encoding: "utf8", input: `capture() { printf '%s\\0' "$@"; }; ${command.replace(/^az-axi /, "capture ")}` }).split("\0").slice(0, -1);
}

describe.each(["sh", "bash"])("command hints in %s", (shell) => {
  it.each(["profile", "tenant", "config"])("routes a single-dash %s selector from a hint", (name) => {
    const value = "-name & 'quoted'";
    const command = `az-axi storage container list --account-name stexample ${formatFlagValue(name, value)}`;
    expect(parseArgs(routeArgv(argumentsOf(shell, command)).argv).flags[name]).toBe(value);
  });
  it.each([[undefined, "a&b'c*"], ["wrong", "a&b'c*"], [undefined, "--prod"], ["wrong", "--prod"]] as const)(
    "preserves confirm=%s for target=%s", (confirm, target) => {
      try {
        enforceGates({ name: "writer", source: "implicit", auth: "token", allowWrites: true, writeSubscriptions: ["id"] }, { method: "DELETE", resource: "arm", path: `/subscriptions/id/resourceGroups/${encodeURIComponent(target)}` }, "destructive", { execute: true, confirm });
        throw new Error("expected confirmation error");
      } catch (err) {
        expect(err).toMatchObject({ code: confirm ? "CONFIRM_MISMATCH" : "CONFIRM_REQUIRED" });
        const hint = (err as { suggestions: string[] }).suggestions[0]!;
        expect(parseArgs(argumentsOf(shell, `az-axi ${hint.replace("Re-run with ", "")}`))).toEqual({ flags: { confirm: target }, positionals: [] });
      }
    },
  );

  it("preserves paging path, version, query and body", async () => {
    fetchMock.mockResolvedValueOnce(json({ value: [], nextLink: NEXT }));
    const path = "/providers/Microsoft.ResourceGraph/resources?api-version=1&x=2";
    const version = "1&2";
    const query = "a=1&b=2";
    const body = '{"text":"a\'b"}';
    const result = await run(["POST", path, "--api-version", version, "--query", query, "--body", body]);
    const hint = (result.help as string[])[0]!;
    const command = hint.slice(hint.indexOf("`") + 1, -1);
    const argv = argumentsOf(shell, command);
    expect(argv).toEqual(["api", "POST", path, "--api-version", version, "--query", query, "--body", body, "--all"]);
    fetchMock.mockClear()
      .mockResolvedValueOnce(json({ value: [], nextLink: NEXT }))
      .mockResolvedValueOnce(json({ value: [{ name: "next" }] }));
    expect(await run(argv.slice(1))).toMatchObject({ value: [{ name: "next" }] });
    expect(requests()).toEqual([
      { method: "POST", url: `https://management.azure.com${path}&a=1&b=2`, body: { text: "a'b" } },
      { method: "GET", url: NEXT },
    ]);
  });

  it("preserves leading-dash paging values through CLI parsing", async () => {
    fetchMock.mockResolvedValueOnce(json({ value: [], nextLink: NEXT }));
    const result = await run(["/things", "--api-version=--version", "--query=--key=value&x=1"]);
    const hint = (result.help as string[])[0]!;
    const argv = argumentsOf(shell, hint.slice(hint.indexOf("`") + 1, -1));
    expect(parseArgs(argv)).toEqual({ positionals: ["api", "/things"], flags: { "api-version": "--version", query: "--key=value&x=1", all: true } });
    fetchMock.mockClear()
      .mockResolvedValueOnce(json({ value: [], nextLink: NEXT }))
      .mockResolvedValueOnce(json({ value: [{ name: "next" }] }));
    expect(await run(argv.slice(1))).toMatchObject({ value: [{ name: "next" }] });
    expect(requests()).toEqual([
      { method: "GET", url: "https://management.azure.com/things?--key=value&x=1&api-version=--version" },
      { method: "GET", url: NEXT },
    ]);
  });
});
