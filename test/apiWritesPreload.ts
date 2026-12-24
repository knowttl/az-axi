// Offline built-CLI fixture. This replaces fetch completely, with no network fallback.
import { appendFileSync, writeFileSync } from "node:fs";
import { deploymentOperationUrl, deploymentRecord, fluxTracking } from "./fixtures/armTracking.ts";

const scenario = process.env.AZ_AXI_TEST_OUTCOME!;
type Rule = { name: string; properties: Record<string, unknown> };
type WriteBody = Rule & { operation?: string; properties: { tags?: Record<string, unknown> } };
let incidentReads = 0;
let tagReads = 0;
const operationUrl = "https://management.azure.com/operations/test?api-version=1";
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), {
  status, headers: { "x-ms-request-id": "req-test", "x-ms-correlation-request-id": "corr-test", ...headers },
});

// Synthetic Sentinel incident shaped like the 2025-09-01 contract. Status,
// severity and classification follow the test environment so previews,
// no-op detection and conflict scenarios stay deterministic.
const incidentBody = (name: string, incidentNumber: number) => ({
  id: `/subscriptions/00000000-0000-0000-0000-000000000021/resourceGroups/rg-demo/providers/Microsoft.OperationalInsights/workspaces/logs-demo/providers/Microsoft.SecurityInsights/incidents/${name}`,
  name,
  type: "Microsoft.SecurityInsights/incidents",
  etag: '"fresh"',
  properties: {
    title: "Offline incident",
    status: process.env.AZ_AXI_TEST_INCIDENT_STATUS ?? "Active",
    severity: process.env.AZ_AXI_TEST_INCIDENT_SEVERITY ?? "High",
    classification: process.env.AZ_AXI_TEST_INCIDENT_CLASSIFICATION ?? "Undetermined",
    ...(process.env.AZ_AXI_TEST_INCIDENT_OWNER === undefined ? {} : { owner: JSON.parse(process.env.AZ_AXI_TEST_INCIDENT_OWNER) }),
    ...(process.env.AZ_AXI_TEST_INCIDENT_DESCRIPTION === undefined ? {} : { description: process.env.AZ_AXI_TEST_INCIDENT_DESCRIPTION }),
    incidentNumber,
  },
});

// Synthetic TagsResource shaped like the 2021-04-01 contract. The tag map
// follows AZ_AXI_TEST_TAGS so tag previews, no-op detection and delete
// scenarios stay deterministic; AZ_AXI_TEST_TAGS_MISSING=1 simulates a scope
// with no tags wrapper yet (merge creates it, delete is a no-op).
const tagsBody = () => ({
  id: "https://management.azure.com/tags/default",
  name: "default",
  type: "Microsoft.Resources/tags",
  properties: { tags: JSON.parse(process.env.AZ_AXI_TEST_TAGS ?? '{"env":"dev"}') },
});

const tagsMissing = () => process.env.AZ_AXI_TEST_TAGS_MISSING === "1" || scenario === "gone";

const tagsGet = () => {
  tagReads += 1;
  if (tagReads > 1 && process.env.AZ_AXI_TEST_TAGS_FRESH !== undefined) {
    const tags = JSON.parse(process.env.AZ_AXI_TEST_TAGS_FRESH);
    if (tags === null) return json({ error: { code: "ResourceNotFound", message: "no tags yet" } }, 404);
    return json({ ...tagsBody(), properties: { tags } }, 200, { etag: '"tags2"' });
  }
  if (tagsMissing()) return json({ error: { code: "ResourceNotFound", message: "no tags yet" } }, 404);
  return json(tagsBody(), 200, { etag: '"tags1"' });
};

const nsgRules = (): Rule[] => {
  if (process.env.AZ_AXI_TEST_NSG_RULES !== undefined) return JSON.parse(process.env.AZ_AXI_TEST_NSG_RULES);
  return [
    { name: "allow-https", properties: { protocol: "Tcp", access: "Allow", priority: 100, direction: "Inbound",
      sourcePortRange: "*", destinationPortRange: "443", sourceAddressPrefix: "Internet", destinationAddressPrefix: "*" } },
    { name: "deny-ssh", properties: { protocol: "*", access: "Deny", priority: 200, direction: "Inbound",
      sourcePortRange: "*", destinationPortRange: "*", sourceAddressPrefix: "*", destinationAddressPrefix: "*" } },
  ];
};

const nsgBody = (nsgName: string) => ({
  id: `/subscriptions/00000000-0000-0000-0000-000000000021/resourceGroups/rg-demo/providers/Microsoft.Network/networkSecurityGroups/${nsgName}`,
  name: nsgName,
  type: "Microsoft.Network/networkSecurityGroups",
  location: "westus",
  tags: { env: "dev" },
  ...(scenario === "nsg-no-etag" ? {} : { etag: '"nsg1"' }),
  properties: { provisioningState: "Succeeded", securityRules: nsgRules() },
});

const nsgNameOf = (pathname: string) => decodeURIComponent(pathname.split("/networkSecurityGroups/")[1]!.split("/")[0]!);
let nsgState: ReturnType<typeof nsgBody> | undefined;

const nsgGet = (pathname: string) => {
  if (process.env.AZ_AXI_TEST_NSG_MISSING === "1" || scenario === "gone") {
    return json({ error: { code: "ResourceNotFound", message: "no such NSG" } }, 404);
  }
  nsgState ??= nsgBody(nsgNameOf(pathname));
  if (pathname.includes("/securityRules/")) {
    const name = decodeURIComponent(pathname.split("/securityRules/")[1]!);
    if (scenario === "nsg-existing-before-put" && !nsgState.properties.securityRules.some((rule) => rule.name === name)) {
      nsgState.properties.securityRules.push({ name, properties: { access: "Allow", priority: 400 } });
    }
    const rule = nsgState.properties.securityRules.find((entry) => entry.name === name);
    if (!rule || ["nsg-readback-missing", "nsg-async-readback-missing", "nsg-location-readback-missing"].includes(scenario)) return json({ error: { code: "ResourceNotFound", message: "no such rule" } }, 404);
    return json({ id: `https://management.azure.com${pathname}`, etag: '"rule1"', ...rule,
      name: scenario === "nsg-readback-name" ? "operator-rule" : rule.name,
      properties: { ...rule.properties,
        ...(scenario === "nsg-readback-normalized" ? {
          sourcePortRange: "", destinationPortRange: "", sourceAddressPrefix: "", destinationAddressPrefix: "",
          sourcePortRanges: [], destinationPortRanges: [], sourceAddressPrefixes: [], destinationAddressPrefixes: [],
          ...rule.properties,
        } : {}),
        provisioningState: "Succeeded" } }, 200, { etag: '"rule1"' });
  }
  return json(nsgState, 200, scenario === "nsg-no-etag" ? {} : { etag: nsgState.etag! });
};

const nsgRulePut = (body: WriteBody) => {
  const rule = ["nsg-readback-mismatch", "nsg-async-readback-mismatch", "nsg-created-readback-mismatch"].includes(scenario)
    ? { ...body, properties: { ...body.properties, access: "Allow" } } : body;
  if (scenario === "nsg-readback-extra-property") rule.properties.description = "operator change";
  if (scenario === "nsg-readback-nonempty-counterpart") rule.properties.destinationPortRanges = ["22"];
  nsgState!.properties.securityRules.push(rule);
  writeFileSync(process.env.AZ_AXI_TEST_NSG_STATE!, JSON.stringify(nsgState));
  if (["async", "nsg-async-readback-mismatch", "nsg-async-readback-missing"].includes(scenario)) return json({}, 202, { "azure-asyncoperation": operationUrl, "retry-after": "0" });
  if (scenario === "nsg-location-readback-missing") return json({}, 202, { location: operationUrl, "retry-after": "0" });
  if (scenario === "nsg-created-readback-mismatch") return json({}, 201, { "azure-asyncoperation": operationUrl, "retry-after": "0" });
  return json(body, 201);
};

const tagsPatch = (body: WriteBody | undefined) => {
  if (scenario === "gone") return json({ error: { code: "ResourceNotFound", message: "gone" } }, 404);
  const sent = body?.properties?.tags ?? {};
  const current = tagReads > 1 && process.env.AZ_AXI_TEST_TAGS_FRESH !== undefined
    ? JSON.parse(process.env.AZ_AXI_TEST_TAGS_FRESH) ?? {}
    : process.env.AZ_AXI_TEST_TAGS_MISSING === "1" ? {} : tagsBody().properties.tags;
  const selected = new Map(Object.entries(sent).map(([key, value]) => [key.toLowerCase(), value]));
  const currentNames = new Map(Object.keys(current).map((key) => [key.toLowerCase(), key]));
  const tags = body?.operation === "Delete"
    ? Object.fromEntries(Object.entries(current).filter(([key, value]) =>
      !selected.has(key.toLowerCase()) ||
      (selected.get(key.toLowerCase()) !== null && selected.get(key.toLowerCase()) !== value)))
    : Object.fromEntries([
      ...Object.entries(current),
      ...Object.entries(sent).map(([key, value]) => [currentNames.get(key.toLowerCase()) ?? key, value]),
    ]);
  return json({ id: "https://management.azure.com/tags/default", name: "default",
    type: "Microsoft.Resources/tags", properties: { tags } });
};

globalThis.fetch = async (url, init = {}) => {
  const method = init.method ?? "GET";
  let body: WriteBody | undefined;
  if (process.env.AZ_AXI_TEST_CAPTURE_BODY === "1" && init.body !== undefined) {
    body = JSON.parse(init.body as string);
  }
  appendFileSync(process.env.AZ_AXI_TEST_REQUESTS!, JSON.stringify({ method, ifMatch: (init.headers as Record<string, string> | undefined)?.["If-Match"],
    ...(process.env.AZ_AXI_TEST_CAPTURE_URL === "1" ? { url: String(url) } : {}),
    ...(body !== undefined ? { body } : {}) }) + "\n");
  if (scenario === "forbidden" || (scenario === "forbidden-write" && method !== "GET")) {
    return json({ error: { code: "Authorization_RequestDenied", message: process.env.AZ_AXI_TEST_REFUSAL ?? "Insufficient privileges to complete the operation." } }, 403);
  }
  if (scenario === "deployment-created" && method === "PUT") {
    const path = new URL(url as string).pathname;
    return json(deploymentRecord(path), 201, {
      location: deploymentOperationUrl(path),
    });
  }
  if (scenario === "flux-accepted" && method === "PATCH") {
    const resourceGroup = new URL(url as string).pathname.split("/providers/")[0]!;
    const flux = fluxTracking(resourceGroup);
    return json(flux.record, 202, {
      "azure-asyncoperation": flux.operationUrl.replace("https:", "http:"), "operation-location": flux.operationPath,
    });
  }
  if (new URL(url as string).pathname === "/operations/test") {
    return json({ status: scenario === "failure" ? "Failed" : "Succeeded", error: { code: "SyntheticFailure", message: "test failure" } });
  }
  if (method === "GET") {
    if (process.env.AZ_AXI_TEST_GET_BODY !== undefined) return json(JSON.parse(process.env.AZ_AXI_TEST_GET_BODY));
    if (new URL(url as string).pathname.includes("/networkSecurityGroups/")) return nsgGet(new URL(url as string).pathname);
    if (scenario === "gone") return json({ error: { code: "ResourceNotFound", message: "gone" } }, 404);
    if (new URL(url as string).pathname.endsWith("/tags/default")) return tagsGet();
    if (new URL(url as string).pathname.includes("/alerts/")) return json({ properties: { status: process.env.AZ_AXI_TEST_ALERT_STATUS ?? "Active" } }, 200, { etag: '"fresh"' });
    const incidentsPath = new URL(url as string).pathname;
    if (incidentsPath.includes("/incidents/") || incidentsPath.endsWith("/incidents")) {
      const path = incidentsPath;
      if (path.includes("/comments/")) {
        return json({ error: { code: "ResourceNotFound", message: "gone" } }, 404);
      }
      if (path.endsWith("/incidents")) {
        return json({ value: [incidentBody("00000000-0000-0000-0000-000000000063", 3177)] });
      }
      const name = path.split("/incidents/")[1]!.split("/")[0]!;
      const incident = incidentBody(name, 3177);
      incidentReads += 1;
      if (scenario === "incident-race") {
        incident.etag = incidentReads === 1 ? '"E1"' : '"E2"';
        incident.properties.status = incidentReads === 1 ? "Active" : "Closed";
      }
      if (scenario === "review-stale") incident.etag = '"E2"';
      return json(incident, 200, { etag: incident.etag });
    }
    // Workspace alias resolution lists ARM workspaces and matches the
    // customer ID from the profile alias.
    if (new URL(url as string).pathname.endsWith("/workspaces")) {
      const guid = process.env.AZ_AXI_TEST_WORKSPACE_ID ?? "00000000-0000-0000-0000-000000000010";
      return json({ value: [{
        id: `/subscriptions/00000000-0000-0000-0000-000000000021/resourceGroups/rg-demo/providers/Microsoft.OperationalInsights/workspaces/logs-demo`,
        name: "logs-demo",
        properties: { customerId: guid },
      }] });
    }
    if (new URL(url as string).pathname === "/subscriptions") return json({ value: [] });
    return json({ tags: { env: scenario === "noop" ? "prod" : "dev" } }, 200, { etag: '"fresh"' });
  }
  if (new URL(url as string).pathname.endsWith("/whatIf")) return json({ properties: { changes: [] } });
  if (scenario === "precondition") return json({ error: { code: "PreconditionFailed", message: "changed" } }, 412);
  if (method === "PATCH" && new URL(url as string).pathname.endsWith("/tags/default")) return tagsPatch(body);
  if (["incident-race", "review-stale"].includes(scenario) && (init.headers as Record<string, string> | undefined)?.["If-Match"] !== '"E2"') {
    return json({ error: { code: "PreconditionFailed", message: "changed" } }, 412);
  }
  if (scenario === "network") throw new Error("synthetic offline network failure");
  if (method === "PUT" && new URL(url as string).pathname.includes("/securityRules/")) return nsgRulePut(body!);
  if (["async", "failure", "timeout", "no-wait", "location"].includes(scenario)) {
    return json({}, 202, { [scenario === "location" ? "location" : "azure-asyncoperation"]: operationUrl,
      "retry-after": scenario === "timeout" ? "1" : "0" });
  }
  if (scenario === "created") return json({}, 201);
  if (new URL(url as string).pathname.includes("/alerts/")) return new Response(null, { status: 204, headers: { "x-ms-request-id": "req-test", "x-ms-correlation-request-id": "corr-test" } });
  if (new URL(url as string).pathname.includes("/incidents/") && method === "PUT") {
    // A comment PUT against a missing incident surfaces the missing target.
    if (scenario === "gone") return json({ error: { code: "ResourceNotFound", message: "gone" } }, 404);
    if (new URL(url as string).pathname.includes("/comments/")) return json({ properties: { message: "offline comment" } }, 201);
    return json(incidentBody("00000000-0000-0000-0000-000000000063", 3177));
  }
  return json({});
};
