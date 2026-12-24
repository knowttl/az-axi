import { spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { describe, expect, it } from "vitest";

// 192.0.2.1 is a documentation address (RFC 5737): without the guard the attempt goes nowhere.
const OUTSIDE = `https://${"192.0.2.1"}/`;
const LOOPBACK = "127.0.0.1";

async function failureCode(url: string): Promise<unknown> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(2000) });
    return "connected";
  } catch (error) {
    return (error as { cause?: { code?: unknown } }).cause?.code ?? (error as { code?: unknown }).code ?? (error as Error).name;
  }
}

describe("tests reach loopback only", () => {
  it("refuses a connection to any other host before it is attempted", async () => {
    expect(await failureCode(OUTSIDE)).toBe("ERR_TEST_NETWORK_REFUSED");
  });

  it("refuses it in a Node process a test starts", () => {
    const child = spawnSync(process.execPath, ["-e",
      `fetch(${JSON.stringify(OUTSIDE)}, { signal: AbortSignal.timeout(2000) }).catch((error) => console.log(error.cause?.code ?? error.name))`],
    { encoding: "utf8" });
    expect(child.stdout.trim()).toBe("ERR_TEST_NETWORK_REFUSED");
  });

  it("still allows a loopback fake", async () => {
    const server = createServer((socket) => socket.end("HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n"));
    await new Promise<void>((resolve) => server.listen(0, LOOPBACK, resolve));
    try {
      const { port } = server.address() as { port: number };
      expect((await fetch(`http://${LOOPBACK}:${port}/`)).status).toBe(204);
    } finally {
      server.close();
    }
  });
});
