import { AxiError } from "axi-sdk-js";
import { sendRequest } from "./client.js";
import type { ResolvedProfile, Resource } from "./config.js";
import { diffResource } from "./diff.js";
import { truncate } from "./format.js";
import { subscriptionOfPath } from "./gates.js";
import type { RequestClass } from "./policy.js";
import { redact } from "./redact.js";
import { shortenResourceId } from "./scope.js";

const BODY_TRUNCATE = 4000;

export interface DryRunRequest {
  profile: ResolvedProfile;
  resource: Resource;
  /** Upper-cased method, as classified. */
  method: string;
  /** Canonical host-root path with the effective query string. */
  path: string;
  cls: RequestClass;
  /** Parsed JSON body, or undefined when absent. */
  body: unknown;
  mergeBody?: (current: unknown) => unknown;
  apiVersion?: string;
  full?: boolean;
  /** Expected resource fields after a POST action; never sent as the request body. */
  desiredState?: unknown;
}

function barePath(path: string): string {
  return path.split(/[?#]/, 1)[0] ?? "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Redacted body, truncated to a string unless --full. Omitted when absent. */
function shownBody(body: unknown, full: boolean): { body?: unknown } {
  if (body === undefined) return {};
  const redacted = redact(body);
  if (full) return { body: redacted };
  const text = JSON.stringify(redacted);
  if (text.length <= BODY_TRUNCATE) return { body: redacted };
  return { body: truncate(text, BODY_TRUNCATE).text };
}

interface Probed {
  current: unknown;
  etag?: string;
}

/** GETs the current state; a missing resource surfaces as NOT_FOUND. */
async function getCurrent(request: DryRunRequest): Promise<Probed> {
  const response = await sendRequest<unknown>(request.profile, {
    method: "GET",
    resource: request.resource,
    path: request.path,
    apiVersion: request.apiVersion,
  });
  const bodyEtag = isRecord(response.body) && typeof response.body.etag === "string" ? response.body.etag : undefined;
  return { current: response.body, etag: response.headers["etag"] ?? bodyEtag };
}

/**
 * Dry run for a dedicated write command (PLAN.md Section 6.13.3). Sends only
 * current-state reads and never the write itself. Callers supply their own
 * execute command hint.
 */
export async function dryRun(request: DryRunRequest): Promise<Record<string, unknown>> {
  const bare = barePath(request.path);
  const subscription = subscriptionOfPath(request.path) ?? "";
  const base = {
    dryRun: true,
    class: request.cls,
    method: request.method,
    target: shortenResourceId(bare),
    subscription,
    ...shownBody(request.body, request.full ?? false),
  };

  if (request.method === "POST" && request.desiredState !== undefined) {
    const url = new URL(request.path, "https://management.azure.com");
    url.pathname = url.pathname.slice(0, url.pathname.lastIndexOf("/"));
    const probed = await getCurrent({ ...request, path: `${url.pathname}${url.search}` });
    const diff = diffResource(probed.current, request.desiredState, "PATCH");
    return { ...base, changes: diff.changes, ...(diff.noop ? { noop: true } : {}) };
  }

  if (request.method === "PUT" || request.method === "PATCH") {
    let probed: Probed;
    try {
      probed = await getCurrent(request);
    } catch (err) {
      if (request.method === "PUT" && !request.mergeBody && err instanceof AxiError && err.code === "NOT_FOUND") {
        return { ...base, creates: true };
      }
      throw err;
    }
    const body = request.mergeBody ? request.mergeBody(probed.current) : request.body;
    const out: Record<string, unknown> = { ...base, ...shownBody(body, request.full ?? false) };
    if (probed.etag) out.etag = probed.etag;
    if (body === undefined) return out;
    const diff = diffResource(probed.current, body, request.method);
    if (diff.noop) return { ...out, changes: [], noop: true };
    return {
      ...out,
      changes: diff.changes,
      ...(diff.remaining > 0 ? { remaining: diff.remaining } : {}),
    };
  }

  return base;
}
