import { describe, expect, it, vi } from "vitest";
import { run } from "../src/commands/api.js";
import { json, useOfflineHttp } from "./offlineHttp.js";

const { fetchMock, requests } = useOfflineHttp();
const ARM = "https://management.azure.com";

describe("api escape hatch", () => {
  it("gets a list path with an explicit method and api-version", async () => {
    fetchMock.mockResolvedValueOnce(json({ value: [{ name: "a" }, { name: "b" }] }));
    const result = await run(["GET", "/subscriptions", "--api-version", "2022-12-01"]);
    expect(requests()).toEqual([{ method: "GET", url: `${ARM}/subscriptions?api-version=2022-12-01` }]);
    expect(result.status).toBe(200);
    expect(result.count).toBe("2 items");
    expect(result.value).toHaveLength(2);
  });

  it("defaults to GET when only a path is given", async () => {
    fetchMock.mockResolvedValueOnce(json({ value: [] }));
    await run(["/subscriptions", "--api-version", "2022-12-01"]);
    expect(requests()).toEqual([{ method: "GET", url: `${ARM}/subscriptions?api-version=2022-12-01` }]);
  });

  it("classifies an absolute Resource Graph URL as a query", async () => {
    vi.stubEnv("AZ_AXI_READ_ONLY", "1");
    fetchMock.mockResolvedValueOnce(json({ data: [{ name: "rg1" }] }));
    const path = `${ARM}/providers/Microsoft.ResourceGraph/resources?api-version=1`;
    const body = { query: "Resources | take 1" };
    const result = await run(["POST", path, "--body", JSON.stringify(body)]);
    expect(result).toMatchObject({ status: 200, data: [{ name: "rg1" }] });
    expect(requests()).toEqual([{ method: "POST", url: path, body }]);
  });

  it("passes resource, query string and parsed body through", async () => {
    vi.stubEnv("AZ_AXI_READ_ONLY", "1");
    fetchMock.mockResolvedValueOnce(json({ totalRecords: 1, data: [{ name: "rg1" }] }));
    const body = { query: "Resources | take 1" };
    await run([
      "POST",
      "/providers/Microsoft.ResourceGraph/resources",
      "--api-version",
      "2024-04-01",
      "--query",
      "k=v&k2=v2",
      "--body",
      JSON.stringify(body),
    ]);
    expect(requests()).toEqual([{
      method: "POST",
      url: `${ARM}/providers/Microsoft.ResourceGraph/resources?k=v&k2=v2&api-version=2024-04-01`,
      body,
    }]);
  });

  it("returns single objects with their status", async () => {
    fetchMock.mockResolvedValueOnce(json({ name: "rg1", location: "westus" }));
    const result = await run(["/resourceGroups/rg1", "--api-version", "2021-04-01"]);
    expect(result.status).toBe(200);
    expect(result).toMatchObject({ name: "rg1", location: "westus" });
  });

  it("truncates long strings at 4,000 chars unless --full", async () => {
    fetchMock.mockResolvedValueOnce(json({ value: [{ name: "x".repeat(5000) }] }));
    const truncated = (await run(["/things", "--api-version", "1"])).value as Array<{ name: string }>;
    expect(truncated[0]?.name.length).toBeLessThan(5000);
    expect(truncated[0]?.name).toContain("truncated");

    fetchMock.mockResolvedValueOnce(json({ value: [{ name: "x".repeat(5000) }] }));
    const full = (await run(["/things", "--api-version", "1", "--full"])).value as Array<{ name: string }>;
    expect(full[0]?.name.length).toBe(5000);
  });

  it("caps rows with --limit and picks --fields", async () => {
    fetchMock.mockResolvedValueOnce(json({ value: [{ a: 1, b: 2 }, { a: 3, b: 4 }] }));
    const limited = await run(["/things", "--api-version", "1", "--limit", "1"]);
    expect((limited.value as unknown[])).toHaveLength(1);

    fetchMock.mockResolvedValueOnce(json({ value: [{ a: 1, b: 2 }] }));
    const picked = await run(["/things", "--api-version", "1", "--fields", "a"]);
    expect(picked.value).toEqual([{ a: 1 }]);
  });

  it("follows nextLink only with --all", async () => {
    fetchMock.mockResolvedValueOnce(json({ value: [1], nextLink: "https://management.azure.com/next1?api-version=1" }));
    const withoutAll = await run(["/things", "--api-version", "1"]);
    expect(withoutAll.count).toBe("1+ items");
    expect((withoutAll.help as string[]).join(" ")).toContain("--all");
    expect((withoutAll.help as string[]).join(" ")).toContain("--api-version 1");

    expect(fetchMock).toHaveBeenCalledOnce();
    fetchMock.mockClear();
    fetchMock
      .mockResolvedValueOnce(json({ value: [1], nextLink: "https://management.azure.com/next1?api-version=1" }))
      .mockResolvedValueOnce(json({ value: [2] }));
    const withAll = await run(["/things", "--api-version", "1", "--all"]);
    expect(withAll.count).toBe("2 items");
    expect(withAll.value).toEqual([1, 2]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("follows nextLink with GET even when the first request was POST", async () => {
    fetchMock
      .mockResolvedValueOnce(json({ value: [1], nextLink: "https://management.azure.com/next1?api-version=1" }))
      .mockResolvedValueOnce(json({ value: [2] }));
    const result = await run(["POST", "/providers/Microsoft.ResourceGraph/resources", "--api-version", "1", "--all"]);
    expect(result.value).toEqual([1, 2]);
    expect(requests()).toEqual([
      { method: "POST", url: `${ARM}/providers/Microsoft.ResourceGraph/resources?api-version=1` },
      { method: "GET", url: `${ARM}/next1?api-version=1` },
    ]);
  });

  it("preserves --resource in the next-page help and omits a fake api-version", async () => {
    fetchMock.mockResolvedValueOnce(json({ value: [{ id: "1" }], nextLink: "https://graph.microsoft.com/v1.0/next" }));
    const result = await run(["/v1.0/users", "--resource", "graph"]);
    const help = (result.help as string[]).join(" ");
    expect(help).toContain("--resource graph");
    expect(help).toContain("--all");
    expect(help).not.toContain("api-version");
  });

  it("rejects bad usage", async () => {
    await expect(run([])).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(run(["GET"])).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(run(["/a", "/b"])).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(run(["/x", "--resource", "vault"])).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(run(["/x", "--api-version", "1", "--body", "not-json"])).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(run(["/x", "--api-version", "1", "--limit", "0"])).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(run(["/x", "--bogus", "1"])).rejects.toMatchObject({ code: "UNKNOWN_FLAG" });
    await expect(run(["DELETE", "/x", "--api-version", "1", "--execute"])).rejects.toMatchObject({ code: "UNKNOWN_FLAG" });
    await expect(run(["DELETE", "/x", "--api-version", "1", "--confirm", "x"])).rejects.toMatchObject({ code: "UNKNOWN_FLAG" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
