import { describe, expect, it } from "vitest";
import { encode } from "@toon-format/toon";
import { callerSecrets, cutBeforeMark, finishRedaction, hideCallerValues, hideCallerWords, hideRawText, hideSecrets, REDACTED, redact as markHidden, redactText, registerSecret, setSecretMode, showVendorSecrets, withSecretsNotice } from "../src/lib/redact.js";
import { cutHidden, truncate } from "../src/lib/format.js";

/** What is printed: the redacted value with every mark finished. */
const redact = <T>(value: T): T => finishRedaction(markHidden(value)).value;
const hiddenIn = (value: unknown): boolean => finishRedaction(markHidden(value)).hidden;

// Synthetic versions of the response shapes that carry credentials.
const FAKE_JWT = "eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.c2ln";

describe("redact", () => {
  it.each([
    ["https://private-user:private-password@hooks.example.com/alerts?code=private-query#private-fragment", REDACTED],
    ["HTTPS://private-user@hooks.example.com:8443/alerts", REDACTED],
    ["https://private%40user:private%3Apassword@[::1]:8443/alerts?code=private-query", REDACTED],
    ["sb://private-user:private-password@bus.example.com/queue?code=private-query", REDACTED],
    ["https://hooks.example.com/alerts?code=public-query#public-fragment", "https://hooks.example.com/alerts?code=public-query#public-fragment"],
  ])("redacts URI credentials while preserving ordinary URIs recursively: %s", (uri, safeUri) => {
    const input = { serviceUri: uri, receivers: [{ endpoint: uri }], uris: [uri] };
    expect(redact(input)).toEqual({ serviceUri: safeUri, receivers: [{ endpoint: safeUri }], uris: [safeUri] });
    expect(input.serviceUri).toBe(uri);
    expect(redact(uri)).toBe(safeUri);
  });

  it.each([
    "CPU: overloaded? Restart the worker",
    "Note: incident#123",
    "Note: incident#456",
    "https://example.com/status? Check incident#123",
    "https://[invalid/alerts?code=public#fragment",
    "mailto:oncall@example.com?subject=public#fragment",
    "//example.com/alerts?code=public#fragment",
    "custom:///alerts?code=public#fragment",
  ])("preserves non-network-URI text in descriptions, logs and previews: %s", (text) => {
    const input = { description: text, logs: [{ message: text }], preview: {
      body: { description: text }, diff: [{ before: text, after: text }],
    } };
    expect(redact(input)).toEqual(input);
    expect(redact(text)).toBe(text);
  });

  it("keeps distinct prose values distinct in write preview diffs", () => {
    const input = { diff: [{ before: "Note: incident#123", after: "Note: incident#456" }] };
    expect(redact(input)).toEqual(input);
  });

  it.each([
    { type: "secureString", value: "private-value" },
    { type: "secureObject", value: { field: "private-value" } },
  ])("redacts supplied $type values using inline template declarations", ({ type, value }) => {
    const properties = {
      parameters: { deploymentInput: { value }, region: { value: "westus" } },
      template: { parameters: { deploymentInput: { type }, region: { type: "String" } } },
    };
    const nested = { resources: [{ properties }] };
    expect(redact(nested)).toEqual({ resources: [{ properties: {
      ...properties, parameters: { deploymentInput: { value: REDACTED }, region: { value: "westus" } },
    } }] });
    expect(properties.parameters.deploymentInput.value).toEqual(value);
  });

  it("keeps nested deployment declarations local to their supplied values", () => {
    const nested = { parameters: { input: { value: "nested-private-value" } }, template: { parameters: { input: { type: "secureString" } } } };
    const input = {
      parameters: { input: { value: "outer-public-value" } },
      template: { parameters: { input: { type: "String" } }, resources: [{ properties: nested }] },
    };
    expect(redact(input)).toEqual({
      ...input,
      template: { ...input.template, resources: [{ properties: {
        ...nested, parameters: { input: { value: REDACTED } },
      } }] },
    });
  });

  it.each([
    { name: "adminPassword", type: "String" },
    { name: "clientSecret", type: "Object" },
    { name: "deploymentInput", type: "secureString" },
    { name: "deploymentInput", type: "SecureObject" },
  ])("redacts values, defaults and allowed values for $name of type $type", ({ name, type }) => {
    const parameter = { type, value: { nested: "private-value" }, defaultValue: "private-default", allowedValues: ["private-allowed"] };
    // A secret-named parameter is hidden whole, a secure-typed one keeps its declared type.
    expect(redact({ parameters: { [name]: parameter } })).toEqual({ parameters: {
      [name]: name === "deploymentInput" ? { type, value: REDACTED, defaultValue: REDACTED, allowedValues: REDACTED } : REDACTED,
    } });
    expect(parameter.defaultValue).toBe("private-default");
  });

  it("retains ordinary parameter values, defaults and allowed values", () => {
    const input = { parameters: { region: { type: "String", value: "westus", defaultValue: "westus", allowedValues: ["westus", "eastus"] } } };
    expect(redact(input)).toEqual(input);
  });

  it("redacts a storage account keys list", () => {
    const out = redact({
      keys: [
        { keyName: "key1", value: "c3ludGhldGljLWtleS1vbmU=", permissions: "FULL" },
        { keyName: "key2", value: "c3ludGhldGljLWtleS10d28=", permissions: "FULL" },
      ],
    });
    expect(out.keys).toEqual([
      { keyName: "key1", value: REDACTED, permissions: "FULL" },
      { keyName: "key2", value: REDACTED, permissions: "FULL" },
    ]);
  });

  it("redacts Cosmos DB keys by name", () => {
    expect(
      redact({ primaryMasterKey: "abc", secondaryMasterKey: "def", primaryReadonlyMasterKey: "ghi", name: "cosmos1" }),
    ).toEqual({ primaryMasterKey: REDACTED, secondaryMasterKey: REDACTED, primaryReadonlyMasterKey: REDACTED, name: "cosmos1" });
  });

  it("redacts ACR credentials, including the name/value pairs under passwords", () => {
    expect(
      redact({ username: "registry1", passwords: [{ name: "password", value: "p1" }, { name: "password2", value: "p2" }] }),
    ).toEqual({
      username: "registry1",
      passwords: [{ name: "password", value: REDACTED }, { name: "password2", value: REDACTED }],
    });
  });

  it("hides scalars in a list under a secret-looking name and keeps the rows of a list of records", () => {
    expect(redact({ passwords: ["p1", 2, true, null, ""], secrets: [{ name: "db", id: "https://kv.vault.azure.net/secrets/db" }] }))
      .toEqual({ passwords: [REDACTED, REDACTED, true, null, ""], secrets: [{ name: "db", id: "https://kv.vault.azure.net/secrets/db" }] });
  });

  it("redacts name/value pairs only inside passwords or keys arrays", () => {
    expect(redact({ tags: [{ name: "env", value: "prod" }] })).toEqual({ tags: [{ name: "env", value: "prod" }] });
    expect(redact({ keys: [{ name: "k", value: "secret-bytes" }] })).toEqual({ keys: [{ name: "k", value: REDACTED }] });
  });

  it.each([
    "DefaultEndpointsProtocol=https;AccountName=stdemo;AccountKey=Zm9v;EndpointSuffix=example.com",
    "Endpoint=sb://demo.example.com/;SharedAccessKeyName=root;SharedAccessKey=Zm9v",
    "SharedAccessSignature sr=demo&sig=Zm9v&se=1",
    "https://stdemo.blob.example.com/c/b?sv=2022-11-02&se=2030-01-01&sp=r&sig=Zm9v%3D",
    "-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----",
    `Authorization: ${FAKE_JWT}`,
    FAKE_JWT,
  ])("redacts the secret-shaped value %#", (value) => {
    expect(redact({ detail: value, list: [value], nested: { deeper: value } })).toEqual({
      detail: REDACTED,
      list: [REDACTED],
      nested: { deeper: REDACTED },
    });
  });

  it.each(["password", "adminPassword", "clientSecret", "accessToken", "connectionString", "sas", "credential", "storageKey", "primaryKeys",
    "authorization", "AUTHORIZATION", "x-api-key", "api-key", "apikey", "ocp-apim-subscription-key", "x-functions-key",
    "custom-key", "custom-token", "custom-secret", "X_API_KEY", "Connection_String", "ADMIN_PASSWORD"])(
    "redacts a string under the key %s",
    (key) => {
      expect(redact({ [key]: "v" })).toEqual({ [key]: REDACTED });
    },
  );

  it("leaves ordinary data, bare `key`, and values of other fields alone", () => {
    const input = {
      name: "vm1",
      key: "env",
      keyVaultUri: "https://kv.example.com/",
      enabled: true,
      count: 5,
      url: "https://management.azure.com/subscriptions",
      nothing: null,
      rows: [{ resource: "a" }, { resource: "b" }],
    };
    expect(redact(input)).toEqual(input);
  });

  it("hides any value under a name that ends in a secret word, flags and counts included", () => {
    expect(redact({ adminPassword: 1234, clientSecret: { value: "v" }, sasToken: true, connectionStrings: { db: "x" }, apiKeys: ["k"] }))
      .toEqual({ adminPassword: REDACTED, clientSecret: REDACTED, sasToken: true, connectionStrings: REDACTED, apiKeys: [REDACTED] });
  });

  it("hides a number only under a real secret name, never a flag or null, and text under a secret-looking name as 0.1 did", () => {
    expect(redact({ maxTokens: 1000, tokenCount: 3, max_tokens: 7, primaryKeys: 2, hasSecrets: true, hasSecret: true, isPassword: false,
      adminPassword: 1234, accountKey: 9, clientSecret: true, password: null, passwords: [true, "p"], publicKey: "ssh-rsa AAAA" }))
      .toEqual({ maxTokens: 1000, tokenCount: 3, max_tokens: 7, primaryKeys: 2, hasSecrets: true, hasSecret: true, isPassword: false,
        adminPassword: REDACTED, accountKey: REDACTED, clientSecret: true, password: null, passwords: [true, REDACTED], publicKey: REDACTED });
  });

  it("hides the caller's own secret where a value equals it whole and as a whole word, never inside other text or keys", () => {
    const secrets = callerSecrets({ password: "Caller-Pass-1", note: "plain", token: REDACTED });
    expect(secrets).toEqual(["Caller-Pass-1"]);
    expect(hideCallerValues({ a: "Caller-Pass-1", b: "xCaller-Pass-1x", "Caller-Pass-1": "k" }, secrets)).toEqual({ a: REDACTED, b: "xCaller-Pass-1x", "Caller-Pass-1": "k" });
    expect(hideCallerWords("tag Caller-Pass-1 refused, unlike xCaller-Pass-1x", secrets)).toBe(`tag ${REDACTED} refused, unlike xCaller-Pass-1x`);
  });

  it("keeps a value readable when a describing word stands right before the secret word", () => {
    const readable = { next_token: "page2", "resp.next_token": "page3", prevToken: "page1", sync_token: "s1", skipToken: "k", has_password: "yes", "meta.has_password": "no" };
    expect(redact(readable)).toEqual(readable);
    expect(redact({ accessToken: "a", this_password: "b", nextTokenSecret: "c" })).toEqual({ accessToken: REDACTED, this_password: REDACTED, nextTokenSecret: REDACTED });
  });

  it("hides the tool's own secret in its RFC 3986 form, with / written as \\/, and in base64 counted in UTF-8 bytes", () => {
    registerSecret("own(sec)ret!a/b*c'd");
    for (const form of ["own%28sec%29ret%21a%2Fb%2Ac%27d", "own(sec)ret!a\\/b*c'd"]) expect(redactText(`x ${form} y`), form).toBe(`x ${REDACTED} y`);
    registerSecret("ééé€");
    expect(redactText(`x ${Buffer.from("ééé€").toString("base64")} y`)).toBe(`x ${REDACTED} y`);
    registerSecret('own"quoted/secret\nvalue');
    expect(redactText(`x ${JSON.stringify('own"quoted/secret\nvalue').slice(1, -1).replaceAll("/", "\\/")} y`)).toBe(`x ${REDACTED} y`);
  });

  it("hides numbers, objects and lists under a secret name whose letters only look like a describing word", () => {
    const names = ["userPassword", "hashedPassword", "issuerKey", "isolationSecret", "requiredPassword", "allowedToken", "sasUri", "sasUrl"];
    for (const name of names) for (const value of [123456, { a: "b" }]) expect(redact({ [name]: value }), name).toEqual({ [name]: REDACTED });
    for (const name of names) expect(redact({ [name]: ["v"] }), name).toEqual({ [name]: [REDACTED] });
    const readable = { hasSecret: 1, is_password: { a: "b" }, requireClientSecret: { mode: "all" }, enableSharedKey: 1, disablePasswordAuthentication: { a: "b" },
      secretPermissions: ["get"], secretName: { a: "b" }, tokenCount: 3, passwordExpiration: 90 };
    expect(redact(readable)).toEqual(readable);
  });

  it("hides secrets before it cuts text, whatever the place of the cut", () => {
    registerSecret("own-secret-crossing-the-cut");
    const secrets = ["own-secret-crossing-the-cut", FAKE_JWT, "password=vendor-secret"];
    try {
      for (const secret of secrets) for (let pad = 60; pad <= 100; pad++) {
        setSecretMode("hidden");
        const cut = finishRedaction(truncate(`${"x".repeat(pad)} ${secret} ${"y".repeat(100)}`, 100).text).value;
        expect(cut, `${secret} at ${pad}`).not.toMatch(/own-|eyJ|password=/);
      }
      for (const mode of ["legacy", "shown"] as const) {
        setSecretMode(mode);
        expect(truncate(`${"x".repeat(90)} own-secret-crossing-the-cut ${"y".repeat(100)}`, 100).text, mode).not.toContain("own");
        expect(truncate(`${"x".repeat(100)} ${FAKE_JWT}`, 100).text, mode).toBe(`${"x".repeat(100)}\n... (truncated, ${101 + FAKE_JWT.length} chars total)`);
      }
    } finally {
      setSecretMode("hidden");
    }
  });

  it("counts a hidden value in cut text with its printed length", () => {
    const text = JSON.stringify(hideSecrets({ password: "p", token: "t", note: "n".repeat(20) }));
    const printed = finishRedaction(text).value;
    expect(cutHidden(text, printed.length)).toEqual({ text, truncated: false, total: printed.length });
    const cut = cutHidden(text, printed.length - 5);
    expect(cut.total).toBe(printed.length);
    expect(finishRedaction(cut.text).value).toBe(`${printed.slice(0, -5)}\n... (truncated, ${printed.length} chars total)`);
  });

  it("hides token= and bare sig= values unless the value is exactly a placeholder", () => {
    const shown = (note: string) => finishRedaction(markHidden({ note }));
    for (const note of ["token=***redacted***realsecret=", "sig=***redacted***YWJj=", "x?a=1&sig=abc", "Server=s;Password=p4ss;", "Pwd=p4ss", "access_token=abc"]) {
      expect(shown(note), note).toEqual({ value: { note: REDACTED }, hidden: true });
    }
    for (const note of ["token=***redacted***", "sig=\"***redacted***\"", "***redacted***", "https://example.com/?$skiptoken=abc", "Password=;"]) {
      expect(shown(note), note).toEqual({ value: { note }, hidden: false });
    }
  });

  it("hides secret values by record shape and leaves an ordinary name and value pair", () => {
    expect(redact({
      item: { id: "https://kv.vault.azure.net/secrets/db/1", value: "s3cret" },
      list: [{ id: "https://kv.vault.azure.net/secrets/a", value: "one" }],
      kubeconfigs: [{ name: "clusterUser", value: "YXBpVmVyc2lvbg==" }],
      kubeConfigs: [{ name: "clusterUser", value: "YXBpVmVyc2lvbg==" }],
      variable: { properties: { isEncrypted: true, value: "\"hidden\"" } },
      plainVariable: { properties: { isEncrypted: false, value: "\"shown\"" } },
      connection: { name: "db", value: "Server=s", type: "SQLAzure" },
      setting: { name: "WEBSITE_TIME_ZONE", value: "UTC" },
    })).toEqual({
      item: { id: "https://kv.vault.azure.net/secrets/db/1", value: REDACTED },
      list: [{ id: "https://kv.vault.azure.net/secrets/a", value: REDACTED }],
      kubeconfigs: [{ name: "clusterUser", value: REDACTED }],
      kubeConfigs: [{ name: "clusterUser", value: REDACTED }],
      variable: { properties: { isEncrypted: true, value: REDACTED } },
      plainVariable: { properties: { isEncrypted: false, value: "\"shown\"" } },
      connection: { name: "db", value: REDACTED, type: "SQLAzure" },
      setting: { name: "WEBSITE_TIME_ZONE", value: "UTC" },
    });
  });

  it("hides raw text by field when it is JSON or one JSON value per line, and by text patterns otherwise", () => {
    const raw = (text: string) => finishRedaction(hideRawText(text)).value;
    expect(JSON.parse(raw('\uFEFF{"name":"a","password":"p","nested":{"note":"AccountKey=k"}}'))).toEqual({ name: "a", password: REDACTED, nested: { note: REDACTED } });
    expect(raw('{"password":"p"}\n{"name":"b"}').split("\n").map((line) => JSON.parse(line))).toEqual([{ password: REDACTED }, { name: "b" }]);
    const text = [
      '<html>{"name": "a", "clientSecret": "s3cret", "partial',
      "password=p4ss&user=me Authorization: Bearer abc.def",
      '<Password>p4ss</Password> <Item key="k" password="p4ss"/>',
      "https://stexample.blob.core.windows.net/c?sv=1&sig=abc token=***redacted*** $skiptoken=page2",
      "eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.c2ln",
      "-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY----- end",
    ].join("\n");
    expect(raw(text)).toBe([
      `<html>{"name": "a", "clientSecret": "${REDACTED}", "partial`,
      `password=${REDACTED}&user=me Authorization: Bearer ${REDACTED}`,
      `<Password>${REDACTED}</Password> <Item key="k" password="${REDACTED}"/>`,
      `https://stexample.blob.core.windows.net/c?sv=1&sig=${REDACTED} token=${REDACTED} $skiptoken=page2`,
      REDACTED,
      `${REDACTED} end`,
    ].join("\n"));
  });

  it("prints raw text as 0.1 did in a legacy run and with secrets shown, apart from the tool's own token", () => {
    registerSecret("own-raw-token-value");
    for (const mode of ["legacy", "shown"] as const) {
      setSecretMode(mode);
      expect(redact(hideRawText('{"password":"p"} own-raw-token-value'))).toBe(`{"password":"p"} ${REDACTED}`);
    }
    setSecretMode("hidden");
  });

  it("keeps settings that only start with a secret word, while text under them stays hidden", () => {
    expect(redact({ passwordRequired: true, disablePasswordAuthentication: false, tokenEnv: { arm: "AZ_AXI_ARM_TOKEN" },
      secretPermissions: ["get", "list"], passwordProfile: { forceChange: true, password: "p" }, secretName: "kv-secret" }))
      .toEqual({ passwordRequired: true, disablePasswordAuthentication: false, tokenEnv: { arm: "AZ_AXI_ARM_TOKEN" },
        secretPermissions: ["get", "list"], passwordProfile: { forceChange: true, password: REDACTED }, secretName: REDACTED });
  });

  it("does not mutate its input", () => {
    const input = { keys: [{ keyName: "k", value: "v" }], password: "p" };
    const copy = structuredClone(input);
    redact(input);
    expect(input).toEqual(copy);
  });

  it("keeps secrets out of the rendered TOON", () => {
    const rendered = encode(redact({ keys: [{ keyName: "key1", value: "c2VjcmV0" }], conn: "AccountKey=Zm9v", jwt: FAKE_JWT }));
    for (const leak of ["c2VjcmV0", "Zm9v", "eyJ"]) expect(rendered).not.toContain(leak);
    expect(rendered).toContain(REDACTED);
  });
});

describe("redaction speed and the showSecrets switch", () => {
  const OLD_JWT = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/;
  const OTHER_PATTERNS = [/AccountKey=/i, /SharedAccessKey=/i, /SharedAccessSignature/i, /[?&]sig=/i, /-----BEGIN/];
  const oldRedacts = (value: string) => OTHER_PATTERNS.some((pattern) => pattern.test(value)) || OLD_JWT.test(value);

  it("hides every string the old JWT pattern hid, and no other, on random strings", () => {
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31);
    const alphabet = ["e", "y", "J", "eyJ", ".", "-", "a", "_", " ", "="];
    for (let round = 0; round < 20000; round++) {
      const value = Array.from({ length: next() % 24 }, () => alphabet[next() % alphabet.length]).join("");
      expect(redact(value) === REDACTED, value).toBe(oldRedacts(value));
    }
  });

  it("scans a large JWT-like or PEM-like input in linear time", () => {
    for (const value of ["-eyJ".repeat(50000), `${"eyJa.".repeat(50000)}`, "-----BEGI".repeat(50000), `${"a".repeat(200000)}eyJ`]) {
      const start = performance.now();
      redact({ properties: { value } });
      expect(performance.now() - start, value.slice(0, 12)).toBeLessThan(500);
    }
  });

  it("shows secret values Azure returns when the profile shows secrets, but never the tool's own token", () => {
    registerSecret("own-access-token-value");
    const answer = { keys: [{ keyName: "key1", value: "c2VjcmV0" }], conn: "AccountKey=Zm9v", note: "Bearer own-access-token-value" };
    try {
      showVendorSecrets(true);
      expect(redact(answer)).toEqual({ ...answer, note: `Bearer ${REDACTED}` });
      expect(hiddenIn(answer)).toBe(false);
    } finally {
      showVendorSecrets(false);
    }
    expect(redact(answer)).toEqual({ keys: [{ keyName: "key1", value: REDACTED }], conn: REDACTED, note: `Bearer ${REDACTED}` });
    expect(hiddenIn(answer)).toBe(true);
  });

  it("records a hidden value only for a value it hid, not for the marker text or the tool's own token", () => {
    registerSecret("own-access-token-value");
    expect(redact({ note: "own-access-token-value", password: REDACTED, text: REDACTED })).toEqual({ note: REDACTED, password: REDACTED, text: REDACTED });
    expect(hiddenIn({ note: "own-access-token-value", password: REDACTED, text: REDACTED })).toBe(false);
  });

  it("adds the notice only when a hidden value is still in the printed answer", () => {
    const fetched = markHidden({ rows: [{ name: "a", password: "x" }, { name: "b" }] }) as { rows: Array<Record<string, unknown>> };
    expect(withSecretsNotice({ rows: fetched.rows.map(({ name }) => ({ name })) })).toEqual({ rows: [{ name: "a" }, { name: "b" }] });
    expect(withSecretsNotice({ rows: fetched.rows.slice(1) })).toEqual({ rows: [{ name: "b" }] });
    const shown = withSecretsNotice({ rows: fetched.rows.slice(0, 1) });
    expect(shown.rows).toEqual([{ name: "a", password: REDACTED }]);
    expect(shown.secretsHidden).toMatch(/hidden as \*\*\*redacted\*\*\*.*showSecrets: true/);
    expect(withSecretsNotice({ line: `tags=${String(markHidden({ password: "x" }).password)}` }).secretsHidden).toBeDefined();
  });

  it.each([["string", "s3cret"], ["number", 123456], ["object", { pin: "1" }], ["list", ["a"]]])(
    "hides a %s under a secret field and keeps empty and null values", (type, value) => {
      const hidden = type === "list" ? [REDACTED] : REDACTED;
      expect(redact({ password: value, clientSecret: value })).toEqual({ password: hidden, clientSecret: hidden });
      expect(redact({ password: null, clientSecret: "", primaryKey: [], secrets: {} })).toEqual({ password: null, clientSecret: "", primaryKey: [], secrets: {} });
    });

  it("hides secret values in a preview and the caller's own input whatever showSecrets says", () => {
    try {
      showVendorSecrets(true);
      expect(markHidden({ password: "x" })).toEqual({ password: "x" });
      const preview = withSecretsNotice(hideSecrets({ dryRun: true, body: { password: "x" } }));
      expect(preview).toEqual({ dryRun: true, body: { password: REDACTED } });
    } finally {
      showVendorSecrets(false);
    }
  });

  it("prints exactly what 0.1 printed in a hosted run without a showSecrets setting", () => {
    const answer = {
      password: "s3cret", passwordRequired: true, maxTokens: 5, tokenEnv: { arm: "AZ_AXI_ARM_TOKEN" },
      passwords: [{ name: "password", value: "p1" }], secrets: [1234], conn: "AccountKey=Zm9v",
      parameters: { adminPassword: { type: "String", value: { nested: "v" }, defaultValue: "d", allowedValues: ["a"] } },
    };
    try {
      setSecretMode("legacy");
      expect(withSecretsNotice(markHidden(answer))).toEqual({
        password: REDACTED, passwordRequired: true, maxTokens: 5, tokenEnv: { arm: "AZ_AXI_ARM_TOKEN" },
        passwords: [{ name: "password", value: REDACTED }], secrets: [1234], conn: REDACTED,
        parameters: { adminPassword: { type: "String", value: REDACTED, defaultValue: REDACTED, allowedValues: REDACTED } },
      });
      expect(finishRedaction(hideSecrets(answer)).value).toEqual(finishRedaction(markHidden(answer)).value);
    } finally {
      setSecretMode("hidden");
    }
  });

  it("never cuts a mark when it truncates text, so a cut-off value is neither shown half nor counted", () => {
    const text = JSON.stringify(hideSecrets({ a: "x".repeat(10), password: "y" }));
    const at = text.indexOf("***hidden-");
    expect(at).toBeGreaterThan(0);
    const markLength = "***hidden-".length + 36 + "***".length;
    for (let limit = at + 1; limit < at + REDACTED.length; limit++) expect(cutBeforeMark(text, limit)).toBe(at);
    expect(cutBeforeMark(text, at + REDACTED.length)).toBe(at + markLength);
    const cut = cutHidden(text, at + 5);
    expect(finishRedaction(cut.text)).toEqual({ value: cut.text, hidden: false });
    expect(cut.text).not.toContain("***hid");
  });

  it("hides the tool's own token in base64 and base64url at every alignment, and keeps short tokens exact", () => {
    const token = "own+token/with?odd~bytes-0123456789";
    registerSecret(token);
    for (const prefix of ["", "a", "ab"]) {
      const encoded = Buffer.from(`${prefix}${token}${prefix}`).toString("base64");
      expect(redactText(`x ${encoded} y`), prefix).not.toContain(Buffer.from(token).toString("base64").slice(4, -4));
      expect(redactText(`x ${encoded.replaceAll("+", "-").replaceAll("/", "_")} y`), prefix).toContain(REDACTED);
    }
    registerSecret("short1");
    expect(redactText(`${Buffer.from("short1").toString("base64")} short1`)).toBe(`${Buffer.from("short1").toString("base64")} ${REDACTED}`);
  });

  it("never cuts the finished placeholder either", () => {
    expect(cutBeforeMark(`ab${REDACTED}cd`, 5)).toBe(2);
    expect(cutBeforeMark(`ab${REDACTED}cd`, 2 + REDACTED.length)).toBe(2 + REDACTED.length);
  });

  it("hides the tool's own secret URL-encoded with escapes in any letter case", () => {
    const secret = "own?client>secret&value";
    registerSecret(secret);
    const encoded = encodeURIComponent(secret);
    for (const variant of [encoded, encoded.toLowerCase(), encoded.replace("%3F", "%3f"), `x=${encoded.replace("%3E", "%3e")}&y=1`]) {
      expect(redactText(variant), variant).not.toMatch(/client%3e|secret%26/i);
      expect(redactText(variant), variant).toContain(REDACTED);
    }
    expect(redactText("%3f%3E unrelated")).toBe("%3f%3E unrelated");
  });

  it("hides the tool's own secret right after a percent sign, in every escape case, plain and base64", () => {
    const secret = "ab12?cd34>ef56~~~>>>";
    registerSecret(secret);
    const url = encodeURIComponent(secret);
    const core = Buffer.from(secret).toString("base64").slice(0, Math.floor(Buffer.byteLength(secret) * 8 / 6));
    const cases = (form: string) => [form, form.replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase()),
      form.replace(/%[0-9A-F]{2}/, (escape) => escape.toLowerCase())];
    for (const prefix of ["%", "%2", "%2f", "%%", "100%a"]) {
      for (const form of [...cases(url), ...cases(encodeURIComponent(core)), core]) {
        const shown = redactText(`x ${prefix}${form} y`);
        expect(shown, `${prefix}${form}`).toBe(`x ${prefix}${REDACTED} y`);
      }
    }
  });

  it("never keeps a secret because a placeholder sits beside it, on random layouts", () => {
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31);
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    for (let round = 0; round < 300; round++) {
      const own = Array.from({ length: 12 + next() % 20 }, () => alphabet[next() % alphabet.length]).join("");
      registerSecret(own);
      const encoded = Buffer.from(own).toString("base64");
      const forms = [own, encoded, encoded.replace(/=+$/, ""), `AccountKey=${own}`, `token=${own}=`];
      const pieces = [REDACTED, `token=${REDACTED}`, `AccountKey=${REDACTED}`, "=", "==", ...forms];
      const text = Array.from({ length: 2 + next() % 5 }, () => pieces[next() % pieces.length]).join(next() % 2 ? "" : " ") + forms[next() % forms.length];
      const shown = redactText(text);
      expect(shown, text).not.toContain(own);
      expect(shown, text).not.toContain(encoded.slice(0, Math.floor(own.length * 8 / 6)));
      const vendor = `token=${REDACTED}vendor${round}secret=`;
      expect(redact({ note: `AccountKey=${REDACTED}vendor${round}YWJj=` }).note, vendor).toBe(REDACTED);
    }
  });
});
