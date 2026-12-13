/**
 * MCP over Streamable HTTP, stateless: each POST carries one JSON-RPC message and gets a JSON answer. No sessions, no
 * server-sent events, no SDK: the few methods a tools-only server needs are written out here, which keeps the
 * Worker's dependencies to the OAuth library (security review, finding 2).
 */

import { SERVER_INSTRUCTIONS, TOOLS, callTool, type ToolHost } from "./tools";

export const SERVER_NAME = "food-diary";
export const SERVER_VERSION = "0.1.0";
/** Newest first: the answer to `initialize` echoes the client's version when it is one of these, else the first. */
export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
/** Bigger requests are refused before they are read. */
const MAX_BODY_BYTES = 64 * 1024;

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

type Answer = { jsonrpc: "2.0"; id: string | number | null; result: unknown } | { jsonrpc: "2.0"; id: string | number | null; error: { code: number; message: string } };

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers } });

const rpcError = (id: string | number | null, code: number, message: string): Answer => ({ jsonrpc: "2.0", id, error: { code, message } });

function isRequest(m: unknown): m is JsonRpcRequest {
  if (!m || typeof m !== "object" || Array.isArray(m)) return false;
  const r = m as Record<string, unknown>;
  const idOk = r["id"] === undefined || r["id"] === null || typeof r["id"] === "string" || typeof r["id"] === "number";
  const paramsOk = r["params"] === undefined || (typeof r["params"] === "object" && r["params"] !== null && !Array.isArray(r["params"]));
  return r["jsonrpc"] === "2.0" && typeof r["method"] === "string" && idOk && paramsOk;
}

/** The answer to one JSON-RPC message, or undefined for a notification. */
export async function answer(message: unknown, host: () => Promise<ToolHost>): Promise<Answer | undefined> {
  if (!isRequest(message)) {
    // A response from the client (to a request this server never sends) needs nothing back.
    if (message && typeof message === "object" && ("result" in message || "error" in message)) return undefined;
    return rpcError(null, INVALID_REQUEST, "Not a JSON-RPC 2.0 request.");
  }
  if (message.id === undefined) return undefined; // notifications/initialized, notifications/cancelled...
  const id = message.id;
  switch (message.method) {
    case "initialize": {
      const asked = message.params?.["protocolVersion"];
      const protocolVersion = (PROTOCOL_VERSIONS as readonly unknown[]).includes(asked) ? (asked as string) : PROTOCOL_VERSIONS[0];
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: SERVER_NAME, title: "Food diary", version: SERVER_VERSION },
          instructions: SERVER_INSTRUCTIONS,
        },
      };
    }
    case "ping":
      return { jsonrpc: "2.0", id, result: {} };
    case "tools/list":
      return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
    case "tools/call": {
      const name = message.params?.["name"];
      if (typeof name !== "string") return rpcError(id, INVALID_PARAMS, "tools/call needs a tool name.");
      if (!TOOLS.some((t) => t.name === name)) return rpcError(id, INVALID_PARAMS, `Unknown tool: ${name.slice(0, 60)}`);
      return { jsonrpc: "2.0", id, result: await callTool(await host(), name, message.params?.["arguments"]) };
    }
    default:
      return rpcError(id, METHOD_NOT_FOUND, `Method not found: ${message.method.slice(0, 60)}`);
  }
}

/** The MCP endpoint. `host` is made only when a tool runs, so starting up costs no Google request. */
export async function handleMcp(request: Request, host: () => Promise<ToolHost>): Promise<Response> {
  // Only Claude's servers call this. A browser page calling it would be a DNS-rebinding or CSRF attempt (MCP spec).
  if (request.headers.get("Origin")) return json(rpcError(null, INVALID_REQUEST, "Browser requests are not accepted."), 403);
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  const type = request.headers.get("Content-Type") ?? "";
  if (!type.toLowerCase().startsWith("application/json")) return json(rpcError(null, INVALID_REQUEST, "Send application/json."), 415);
  const length = Number(request.headers.get("Content-Length") ?? 0);
  if (length > MAX_BODY_BYTES) return json(rpcError(null, INVALID_REQUEST, "Request too large."), 413);
  const body = await request.text();
  if (new TextEncoder().encode(body).length > MAX_BODY_BYTES) return json(rpcError(null, INVALID_REQUEST, "Request too large."), 413);
  let message: unknown;
  try {
    message = JSON.parse(body);
  } catch {
    return json(rpcError(null, PARSE_ERROR, "Not JSON."), 400);
  }
  // Batches left the protocol in 2025-06-18; older clients may still send one.
  if (Array.isArray(message)) {
    if (message.length === 0 || message.length > 20) return json(rpcError(null, INVALID_REQUEST, "Empty or oversized batch."), 400);
    const answers: Answer[] = [];
    for (const m of message) {
      const a = await answer(m, host);
      if (a) answers.push(a);
    }
    return answers.length ? json(answers) : new Response(null, { status: 202 });
  }
  const a = await answer(message, host);
  return a ? json(a) : new Response(null, { status: 202 });
}
