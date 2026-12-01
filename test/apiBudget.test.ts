import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { encode as encodeToon } from "@toon-format/toon";
import { encode as encodeTokens } from "gpt-tokenizer";
import { describe, expect, it } from "vitest";
import { run } from "../src/commands/api.js";
import { json, useOfflineHttp } from "./offlineHttp.js";
import { SUB_A, apiListResponse, apiWriteBody, apiWriteResponse } from "./samples.js";

const http = useOfflineHttp();
const TARGET = `/subscriptions/${SUB_A}/resourceGroups/rg-demo`;

describe("api token budgets", () => {
  it("keeps the subscription list under 135 tokens", async () => {
    http.fetchMock.mockResolvedValueOnce(json(apiListResponse));
    const result = await run(["GET", "/subscriptions", "--api-version", "2022-12-01"]);
    expect(encodeTokens(encodeToon(result)).length).toBeLessThanOrEqual(135);
  });

  it.each(["inline", "body-file"])("keeps a write with a %s body under 140 tokens", async (source) => {
    const argv = ["PATCH", TARGET, "--api-version", "2021-04-01"];
    if (source === "body-file") {
      const file = join(http.dir, "body.json");
      writeFileSync(file, JSON.stringify(apiWriteBody, null, 2));
      argv.push("--body-file", file);
    } else {
      argv.push("--body", JSON.stringify(apiWriteBody));
    }
    http.fetchMock.mockResolvedValueOnce(json(apiWriteResponse));
    const result = await run(argv);
    expect(http.requests()).toEqual([{
      method: "PATCH", url: `https://management.azure.com${TARGET}?api-version=2021-04-01`, body: apiWriteBody,
    }]);
    expect(encodeTokens(encodeToon(result)).length).toBeLessThanOrEqual(140);
  });
});
