// Offline built-CLI fixture. This replaces fetch completely, with no network fallback.
import { appendFileSync } from "node:fs";

const answers = JSON.parse(process.env.AZ_AXI_TEST_ANSWERS!) as Record<string, { status?: number; body: string }>;

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const method = init?.method ?? "GET";
  appendFileSync(process.env.AZ_AXI_TEST_REQUESTS!, `${method} ${String(input)}\n`);
  const answer = answers[method] ?? answers.any;
  if (!answer) throw new Error(`no offline answer for ${method}`);
  return new Response(answer.body, { status: answer.status ?? 200, headers: { "x-ms-request-id": "req-test" } });
}) as typeof fetch;
