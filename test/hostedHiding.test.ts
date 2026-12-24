import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { formatError } from "../src/lib/errors.js";
import { finishRedaction, redact, redactText, registerSecret, setSecretMode } from "../src/lib/redact.js";
import { truncate } from "../src/lib/format.js";
import { runCommand } from "../src/lib/registry.js";
import * as v01 from "./fixtures/redact-0.1.18.js";
import * as v02 from "./fixtures/redact-0.2.0.js";
import { useOfflineHttp } from "./offlineHttp.js";

const SUB = "00000000-0000-0000-0000-000000000021";
const TARGET = `/subscriptions/${SUB}/resourceGroups/rg-demo`;
const base64url = (text: string) => Buffer.from(text).toString("base64url");
const OWN = "Offline/Own+Credential=0123456789";
/** A vendor token that carries the tool's own credential in its middle part. */
const JWT_AROUND_OWN = `eyJhbGciOiJub25lIn0.${base64url(JSON.stringify({ note: "vendor-part", tok: OWN, end: "x" }))}.vendorsignature`;
const OWN_JWT = `eyJhbGciOiJub25lIn0.${base64url('{"sub":"own"}')}.ownsignature`;

describe("hidden text against the frozen 0.1.18 and 0.2.0 rules, seeded", { timeout: 60_000 }, () => {
  const http = useOfflineHttp();
  const TOKENS = { opaque: OWN, jwt: OWN_JWT } as const;
  let seed = 1;
  const random = () => { // mulberry32
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  let canaries = 0;
  const canary = () => `c${String(canaries++).padStart(6, "0")}v`;
  const ownForm = (own: string): string => pick([own, own, encodeURIComponent(own), Buffer.from(own).toString("base64"), base64url(`user:${own}`),
    own.replaceAll("/", "\\/"), `eyJ${canary()}.${base64url(JSON.stringify({ tok: own, n: 1 }))}.${canary()}`]);
  const fragment = (own: string): string => pick([
    () => canary(), () => `${canary()} ${canary()}`, () => ownForm(own), () => ownForm(own),
    () => `${pick(["?", "&", ""])}${pick(["sig", "token", "code"])}=${canary()}`,
    () => `${pick(["AccountKey", "SharedAccessKey", "Password"])}=${canary()};`,
    () => `Authorization: ${pick(["Bearer", "Basic"])} ${pick([canary(), ownForm(own)])}`,
    () => `${pick(["", own])}eyJ${canary()}.${canary()}.${canary()}`,
    () => `-----BEGIN PRIVATE KEY-----\n${canary()}\n${pick(["-----END PRIVATE KEY-----", ""])}`,
    () => `https://${pick(["", `user:${canary()}@`])}h.example.com/${canary()}?a=${canary()}`,
    () => `"${pick(["password", "name"])}": "${canary()}"`,
  ])();
  const vendorText = (own: string, long: boolean): string => {
    const text = () => Array.from({ length: 1 + Math.floor(random() * 4) }, () => fragment(own)).join(pick([" ", "\n", ",", ";", "", "'", "&"]));
    return long && random() < 0.3 ? `${text()} ${"pad ".repeat(Math.floor(random() * 130))}${text()}` : text();
  };

  /**
   * What each version printed for the same vendor text: as a field, as an error, as an error whose JSON
   * writes each slash as `\/`, as an error code and as an error inside a partial answer.
   */
  type Printed = { output: string; error: string; escaped: string; code: string; partial: string };
  const errorBody = (error: { code: string; message: string }, escaped = false): string => {
    const body = JSON.stringify({ error });
    return escaped ? body.replaceAll("/", "\\/") : body;
  };
  const PARTIAL = "Log Analytics reported a partial error (PartialError): m; ";
  const v01Prints = (text: string, own: string): Printed => {
    const joined = `${PARTIAL}${text}`;
    const print = (value: unknown) => v01.redactText(JSON.stringify(v01.redact(value)));
    // 0.1 replaced the sent credential in the answer as it came, before it read the JSON.
    const read = (body: string) => (JSON.parse(body.split(own).join(v01.REDACTED)) as { error: { code: string; message: string } }).error;
    const denied = (escaped: boolean) => print({ error: `access denied: ${read(errorBody({ code: "AuthorizationFailed", message: text }, escaped)).message.slice(0, 400)}` });
    return {
      output: print({ note: text, clientSecret: text }),
      error: denied(false),
      escaped: denied(true),
      code: print({ help: [`error code: ${read(errorBody({ code: text, message: "m" })).code}`] }),
      partial: print({ warning: joined.length > 500 ? `${joined.slice(0, 500)}...` : joined }),
    };
  };
  const v02Prints = (text: string, own: string): Printed => {
    const print = (value: unknown) => v02.redactText(JSON.stringify(v02.finishRedaction(v02.redact(value)).value));
    const joined = `${PARTIAL}${text}`, hidden = v02.hideReasonBeforeCut(joined), error = v02.redactText(text.split(own).join(v02.REDACTED));
    return {
      output: print({ note: text, clientSecret: text }),
      error: print({ error: `access denied: ${error.slice(0, v02.cutBeforeMark(error, 400))}` }),
      escaped: print({ error: `access denied: ${error.slice(0, v02.cutBeforeMark(error, 400))}` }),
      code: print({ help: [`error code: ${text}`] }),
      partial: print({ warning: joined.length <= 500 ? joined : v02.printedLength(hidden) > 500 ? `${hidden.slice(0, v02.cutBeforeMark(hidden, 500))}...` : hidden }),
    };
  };
  const nowPrints = async (text: string): Promise<Printed> => {
    const api = async (status: number, body: string) => {
      http.fetchMock.mockImplementationOnce(async () => new Response(body, { status }));
      try {
        return redactText(JSON.stringify(await runCommand("api", ["GET", TARGET, "--api-version", "1", "--full"])));
      } catch (error) {
        return redactText(formatError(error).output);
      }
    };
    http.fetchMock.mockImplementationOnce(async () => new Response(JSON.stringify({ tables: [{ name: "PrimaryResult", columns: [{ name: "a", type: "string" }], rows: [["b"]] }],
      error: { code: "PartialError", message: "m", details: [{ message: text }] } })));
    const partial = redactText(JSON.stringify(await runCommand("logs", ["query", "Heartbeat", "--workspace", SUB])));
    const denied = { code: "AuthorizationFailed", message: text };
    return { output: await api(200, JSON.stringify({ note: text, clientSecret: text })), error: await api(403, errorBody(denied)), escaped: await api(403, errorBody(denied, true)),
      code: await api(403, errorBody({ code: text, message: "m" })), partial };
  };
  const shownIn = (text: string) => new Set(text.match(/c\d{6}v/g) ?? []);

  it.each([
    ["a hosted run without a setting", "0.1.18", true, undefined, "opaque"],
    ["a hosted run without a setting", "0.1.18", true, undefined, "jwt"],
    ["showSecrets off", "0.2.0", false, undefined, "opaque"],
    ["showSecrets off", "0.2.0", true, false, "jwt"],
    ["showSecrets on", "0.2.0", false, true, "opaque"],
    ["showSecrets on", "0.2.0", true, true, "jwt"],
  ] as const)("%s shows nothing %s hid (hosted: %s, showSecrets: %s, own credential: %s)", async (_name, version, hosted, showSecrets, shape) => {
    const own = TOKENS[shape];
    seed = 4242;
    canaries = 0;
    for (const secret of ["ARM", "LOGS"]) vi.stubEnv(`AZ_AXI_${secret}_TOKEN`, undefined);
    writeFileSync(join(http.dir, "config.json"), JSON.stringify({ version: 1, defaultProfile: "p", profiles: { p: { auth: "token", subscriptions: [SUB],
      armToken: { env: "OWN_TOKEN" }, logsToken: { env: "OWN_TOKEN" }, ...(showSecrets === undefined ? {} : { showSecrets }) } } }), { mode: 0o600 });
    vi.stubEnv("OWN_TOKEN", own);
    vi.stubEnv("AZ_AXI_GRAPH_TOKEN", undefined);
    if (hosted) vi.stubEnv("AZ_AXI_HOSTED", "1");
    v01.registerSecret(own);
    v02.registerSecret(own);
    v02.setSecretMode(showSecrets ? "shown" : "hidden");
    const shown = { output: 0, error: 0, escaped: 0, code: 0, partial: 0 };
    for (let round = 0; round < 400; round++) {
      // Longer hidden parts can move text before a cut, so only the 0.1 cut, which stays where it was, is compared with long text.
      const text = vendorText(own, version === "0.1.18");
      const before = version === "0.1.18" ? v01Prints(text, own) : v02Prints(text, own), now = await nowPrints(text);
      for (const surface of ["output", "error", "escaped", "code", "partial"] as const) {
        const visible = shownIn(before[surface]);
        const extra = [...shownIn(now[surface])].filter((value) => !visible.has(value));
        expect(extra, `${surface}: ${JSON.stringify(text)}\n${now[surface]}`).toEqual([]);
        for (const form of [own, encodeURIComponent(own), Buffer.from(own).toString("base64").slice(0, -4)]) expect(now[surface]).not.toContain(form);
        expect(now[surface]).not.toMatch(/\*\*\*(?:hidden|whole)-/);
        if (shownIn(now[surface]).size) shown[surface]++;
      }
    }
    // Every surface showed text in many rounds, so an empty answer cannot pass.
    for (const count of Object.values(shown)) expect(count).toBeGreaterThan(50);
  });

  it("hides a vendor token right behind the own credential in every part of a query error", async () => {
    writeFileSync(join(http.dir, "config.json"), JSON.stringify({ version: 1, defaultProfile: "p", profiles: { p: { auth: "token", subscriptions: [SUB], logsToken: { env: "OWN_TOKEN" } } } }), { mode: 0o600 });
    vi.stubEnv("OWN_TOKEN", OWN);
    for (const resource of ["ARM", "GRAPH", "LOGS"]) vi.stubEnv(`AZ_AXI_${resource}_TOKEN`, undefined);
    vi.stubEnv("AZ_AXI_HOSTED", "1");
    const text = `${OWN}eyJvendor.part.sig`;
    const body = JSON.stringify({ error: { code: text, message: "outer", innererror: { code: text, message: "visible reason", line: 1, pos: 2, token: text } } });
    http.fetchMock.mockImplementation(async () => new Response(body, { status: 400 }));
    const output = await runCommand("logs", ["query", "Heartbeat", "--workspace", SUB]).then(() => "", (error: unknown) => redactText(formatError(error).output));
    expect(output).toContain("visible reason");
    expect(output).toContain("diagnostics[1]");
    expect(output).not.toMatch(/eyJvendor|part\.sig/);
    expect(output).not.toContain(OWN);
  });

  it("replaces overlapping forms in one pass, in time that grows with the text", () => {
    registerSecret(OWN);
    registerSecret(OWN_JWT);
    const parts = [`${JWT_AROUND_OWN} `, `password=${OWN}&`, `${OWN.slice(0, 20)}`, "eyJa.", "-----BEGI", `"token": "x${OWN}" `];
    try {
      for (const mode of ["legacy", "hidden", "shown"] as const) {
        setSecretMode(mode);
        for (const part of parts) {
          const text = part.repeat(Math.ceil(400_000 / part.length));
          const start = performance.now();
          for (const printed of [finishRedaction(redact({ text })).value.text, finishRedaction(redact(truncate(text, 200).text)).value]) expect(printed).not.toContain(OWN);
          expect(performance.now() - start, `${mode} ${part.slice(0, 12)}`).toBeLessThan(2000);
        }
      }
    } finally {
      setSecretMode("hidden");
    }
  });
});
