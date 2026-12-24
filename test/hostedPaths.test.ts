import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runCommand } from "../src/lib/registry.js";
import { json, useOfflineHttp } from "./offlineHttp.js";

const SUB = "00000000-0000-0000-0000-000000000021";
const TARGET = `/subscriptions/${SUB}/resourceGroups/rg-demo`;
const HOST = "https://management.azure.com";

/**
 * Every kind of path spelling that 0.1.18 sent in a write and a hosted run refuses, with the path 0.1.18 sent.
 * docs/safety.md "Hosted by Artium" lists the same kinds.
 */
const REFUSED: readonly [kind: string, spelled: string, sent: string][] = [
  ["double slash", `${TARGET}//x`, `${TARGET}//x`],
  ["double slash in front", `/${TARGET}`, TARGET],
  ["double slash at the end", `${TARGET}//`, `${TARGET}//`],
  ["encoded slash", `${TARGET}/a%2Fb`, `${TARGET}/a%2Fb`],
  ["encoded slash in a tag value", `/subscriptions/${SUB}/tagNames/env/tagValues/runbooks%2Fvm`, `/subscriptions/${SUB}/tagNames/env/tagValues/runbooks%2Fvm`],
  ["dot segment", `${TARGET}/./x`, `${TARGET}/x`],
  ["parent segment", `${TARGET}/x/../y`, `${TARGET}/y`],
  ["encoded parent segment", `${TARGET}/x/%2e%2E/y`, `${TARGET}/y`],
  ["backslash", `${TARGET}\\x`, `${TARGET}/x`],
  ["backslash after the host", `${HOST}\\subscriptions\\${SUB}`, `/subscriptions/${SUB}`],
  ["encoded backslash", `${TARGET}/a%5Cb`, `${TARGET}/a%5Cb`],
  ["tab", `${TARGET}/a\tb`, `${TARGET}/ab`],
  ["line end inside the path", `${TARGET}\r?a=1`, TARGET],
  ["control character", `${TARGET}/a\x01b`, `${TARGET}/a%01b`],
  ["encoded control character", `${TARGET}/a%0Ab`, `${TARGET}/a%0Ab`],
  ["lone percent sign", `${TARGET}%`, `${TARGET}%`],
  ["malformed percent-encoding", `${TARGET}/a%C3`, `${TARGET}/a%C3`],
  ["double-encoded segment", `${TARGET}/https%253A%252F%252Fx`, `${TARGET}/https%253A%252F%252Fx`],
  ["tab in the host part", `${HOST.replace("azure", "az\ture")}${TARGET}`, TARGET],
];

describe("path spellings in a hosted run, offline only", () => {
  const http = useOfflineHttp();
  const profile = (settings: Record<string, unknown>) =>
    writeFileSync(join(http.dir, "config.json"), JSON.stringify({ version: 1, defaultProfile: "p", profiles: { p: { auth: "token", allowWrites: true, ...settings } } }), { mode: 0o600 });
  beforeEach(() => {
    profile({ subscriptions: [SUB] });
    vi.stubEnv("AZ_AXI_HOSTED", "1");
    http.fetchMock.mockImplementation(async () => json({}));
  });
  const api = (method: string, path: string) => runCommand("api", [method, path, "--api-version", "1", ...(method === "GET" ? [] : ["--body", "{}"])]);
  const sentPaths = () => http.requests().map(({ url }) => new URL(url).pathname);

  it.each(REFUSED)("%s: 0.1.18 sent it, now a write is refused and a read is sent as before", async (_kind, spelled, sent) => {
    await expect(api("PUT", spelled)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(api("POST", spelled)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(sentPaths()).toEqual([]);
    await api("GET", spelled);
    expect(sentPaths()).toEqual([sent]);
  });

  it.each(["listkeys()", "list,", "listKeys;x", "listKeys.", "listKeys%20"])("a credential action spelled %s: 0.1.18 sent it, now refused", async (action) => {
    await expect(api("POST", `${TARGET}/providers/Microsoft.Web/sites/app/${action}`)).rejects.toMatchObject({ code: "READ_ONLY" });
    expect(sentPaths()).toEqual([]);
  });

  it.each([`${TARGET}//`, ...REFUSED.map(([, spelled]) => spelled).filter((spelled) => spelled.startsWith(TARGET) && !spelled.includes("?"))])(
    "tag update --resource-id %j: 0.1.18 sent it, now refused, the preview too", async (id) => {
      const tag = ["update", "--subscription", SUB, "--resource-id", id, "--operation", "merge", "--tags", "env=prod"];
      for (const settings of [{ subscriptions: [SUB] }, {}]) {
        profile(settings);
        for (const argv of [tag, [...tag, "--execute"]]) await expect(runCommand("tag", argv)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
      }
      expect(sentPaths()).toEqual([]);
    });

  it("a control character in a name of another named write: 0.1.18 sent it, now refused, the preview too", async () => {
    const alert = ["alert", "update", "--subscription", SUB, "--location", "westus", "--name", "a\tb", "--status", "dismiss"];
    for (const settings of [{ subscriptions: [SUB] }, {}]) {
      profile(settings);
      for (const argv of [alert, [...alert, "--execute"]]) await expect(runCommand("security", argv)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    }
    expect(http.requests().filter(({ method }) => method !== "GET")).toEqual([]);
  });

  it("sends a path that ends in a line end, as a file with Windows line ends gives it, without the line end", async () => {
    for (const end of ["\r", "\n", "\r\n"]) for (const path of [TARGET, `${HOST}${TARGET}`, `${TARGET}?a=1`]) {
      http.fetchMock.mockClear();
      await api("PUT", `${path}${end}`);
      expect(http.requests()).toMatchObject([{ method: "PUT", url: `${HOST}${TARGET}?${path.endsWith("a=1") ? "a=1&" : ""}api-version=1` }]);
    }
    http.fetchMock.mockClear();
    await expect(api("POST", `${TARGET}/listKeys\r\n`)).rejects.toMatchObject({ code: "READ_ONLY" });
    vi.stubEnv("AZ_AXI_HOSTED", undefined);
    await expect(api("PUT", `${TARGET}\r\n`)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(sentPaths()).toEqual([]);
  });
});
