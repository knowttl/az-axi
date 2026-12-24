import { AxiError } from "axi-sdk-js";
import { identityOf } from "./auth.js";
import { ApiRequestError, sendRequest, type ApiResponse } from "./client.js";
import type { ResolvedProfile } from "./config.js";
import { diffResource } from "./diff.js";
import { assertOperationUrl, operationUrls, opStatusCommand, pollOperation } from "./lro.js";
import { shortenResourceId } from "./scope.js";
import { quoteFlagValue } from "./shell.js";
import { appendWriteLog } from "./writeLog.js";
import { WriteExecutionError } from "./errors.js";
export { WriteExecutionError } from "./errors.js";

/** Execute only after gates 1-5 pass; the client repeats them before sending. */
export async function executeWrite(options: {
  profile: ResolvedProfile;
  method: string;
  path: string;
  cls: "write" | "destructive";
  body: unknown;
  mergeBody?: (current: unknown) => unknown;
  isNoop?: (current: unknown) => boolean;
  verify?: () => Promise<void>;
  ifMatch?: string;
  confirm?: string;
  selectors: string;
  timeoutMs: number;
  noWait: boolean;
  /**
   * A missing probe target means empty current state for no-op detection or sending.
   * Opt-in only: native tag updates PATCH a tags wrapper that does not exist
   * until the first merge creates it. Other PATCH callers keep fail-fast NOT_FOUND.
   */
  allowMissing?: boolean;
  /** Expected resource fields after a POST action, used only for no-op detection. */
  desiredState?: unknown;
  /** Operation-specific limits on review-to-execute protection. */
  protection?: string;
  /** Secrets the caller sent, hidden in Azure's reason. */
  callerSecrets?: readonly string[];
}): Promise<Record<string, unknown>> {
  const { profile, method, path } = options;
  const started = Date.now();
  const url = new URL(path);
  const pathname = url.pathname.replace(/\/+$/, "");
  const probePath = method === "POST" ? `${url.origin}${pathname.slice(0, pathname.lastIndexOf("/"))}${url.search}` : path;
  const verifyUrl = new URL(probePath);
  const help = [`Verify with \`az-axi api GET ${quoteFlagValue(verifyUrl.pathname + verifyUrl.search)}${options.selectors ? ` ${options.selectors}` : ""}\``];
  const base = {
    target: shortenResourceId(url.pathname),
    ...(options.protection ? { protection: options.protection } : options.ifMatch === undefined ? { protection: "review-to-execute protection was not used" } : {}),
  };
  const handoff = { sent: false };
  let identity = "token (identity unavailable)";
  const notSent = (error: unknown, outcome: string): WriteExecutionError => {
    const output = { ...base, result: "write not sent", status: 0, durationSec: (Date.now() - started) / 1000 };
    try {
      journal({ identity, outcome, sent: false });
    } catch {
      return new WriteExecutionError(new AxiError(`write outcome: ${outcome}, write not sent; could not append the write log`, "API_ERROR", [
        "Check the write log location and permissions before executing another write",
      ]), { ...output, result: "write log failed" }, help);
    }
    return new WriteExecutionError(error instanceof AxiError ? error : new AxiError("write preparation failed", "API_ERROR", help), output, help);
  };
  const journal = (entry: { identity: string; outcome: string; sent: boolean; response?: ApiResponse<unknown> }) =>
    appendWriteLog({ profile: profile.name, identity: entry.identity, class: options.cls, method, url: path,
      requestId: entry.response?.requestId, correlationId: entry.response?.correlationId,
      httpStatus: entry.response?.status ?? 0, outcome: entry.outcome, sent: entry.sent });
  let current: ApiResponse<unknown> | undefined;
  let missing: ApiRequestError | undefined;
  let body: unknown;
  try {
    // Token mode has no account lookup. Do not decode or log the bearer token.
    if (profile.auth === "az") identity = (await identityOf(profile)).name;
    const absentOk = method === "PUT" || method === "DELETE" || method === "POST" ||
      (method === "PATCH" && options.allowMissing === true);
    try {
      current = await sendRequest(profile, { path: probePath });
    } catch (error) {
      if (!(error instanceof AxiError) || error.code !== "NOT_FOUND" || options.mergeBody !== undefined || options.desiredState !== undefined || !absentOk) throw error;
      if (error instanceof ApiRequestError) missing = error;
    }
    body = options.mergeBody ? options.mergeBody(current!.body) : options.body;
  } catch (error) {
    throw notSent(error, error instanceof AxiError ? error.code : "API_ERROR");
  }
  const noop = options.isNoop ? options.isNoop(current?.body) : method === "DELETE" ? current === undefined :
    (method === "PUT" || method === "PATCH") && current !== undefined && body !== undefined && diffResource(current.body, body, method).noop ||
    method === "POST" && current !== undefined && options.desiredState !== undefined && diffResource(current.body, options.desiredState, "PATCH").noop;
  if (noop) {
    return { ...base, result: "already in desired state (no-op)", status: current?.status ?? 404,
      requestId: current?.requestId ?? missing?.requestId, correlationId: current?.correlationId ?? missing?.correlationId,
      durationSec: (Date.now() - started) / 1000, help };
  }
  const bodyEtag = current?.body !== null && typeof current?.body === "object" && "etag" in current.body && typeof current.body.etag === "string" ? current.body.etag : undefined;
  const ifMatch = options.ifMatch ?? current?.headers.etag ?? bodyEtag;
  let response: ApiResponse<unknown> | undefined;
  let operationUrl: string | undefined;
  let outcome = "success";
  try {
    response = await sendRequest(profile, { method, path, body, ifMatch, execute: true, confirm: options.confirm, handoff, callerSecrets: options.callerSecrets });
    const urls = operationUrls(response);
    const candidate = urls.asyncOperationUrl ?? urls.locationUrl;
    if ((response.status === 201 || response.status === 202) && candidate) {
      operationUrl = assertOperationUrl(candidate);
    }
    await options.verify?.();
    if (operationUrl) {
      if (options.noWait) {
        return { ...base, result: "operation accepted", status: response.status, operationUrl,
          requestId: response.requestId, correlationId: response.correlationId,
          durationSec: (Date.now() - started) / 1000,
          help: [opStatusCommand(operationUrl, profile), ...help] };
      }
      await pollOperation(profile, urls, { timeoutMs: options.timeoutMs });
    } else if (response.status === 202) {
      throw new AxiError("write accepted without an operation URL", "API_ERROR", help);
    }
    return { ...base, result: "done", status: response.status, requestId: response.requestId,
      correlationId: response.correlationId, durationSec: (Date.now() - started) / 1000, help };
  } catch (error) {
    outcome = error instanceof AxiError ? error.code : "API_ERROR";
    if (error instanceof ApiRequestError && response === undefined) {
      response = { status: error.httpStatus, requestId: error.requestId, correlationId: error.correlationId,
        headers: {}, body: undefined, clientRequestId: "" };
    }
    const failure = error instanceof AxiError ? error : new AxiError("write execution failed", "API_ERROR", help);
    throw new WriteExecutionError(failure, { ...base, result: handoff.sent ? "failed" : "write not sent", status: response?.status ?? 0,
      ...(operationUrl ? { operationUrl } : {}),
      requestId: response?.requestId, correlationId: response?.correlationId,
      durationSec: (Date.now() - started) / 1000 }, operationUrl ? [opStatusCommand(operationUrl, profile), ...help] : help);
  } finally {
    try {
      journal({ identity, outcome, sent: handoff.sent, response });
    } catch {
      throw new WriteExecutionError(new AxiError(`write outcome: ${outcome}; could not append the write log`, "API_ERROR", [
        "Check the write log location and permissions before executing another write",
      ]), { ...base, result: "write log failed", status: response?.status ?? 0,
        ...(operationUrl ? { operationUrl } : {}),
        requestId: response?.requestId, correlationId: response?.correlationId,
        durationSec: (Date.now() - started) / 1000 }, operationUrl ? [opStatusCommand(operationUrl, profile), ...help] : help);
    }
  }
}
