export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: unknown;
  error?: { code: number; message: string };
}

export interface McpProbe {
  serverName: string;
  protocolVersion: string;
  tools: string[];
}

export const PROTOCOL_VERSION = "2025-06-18";

interface Session {
  endpoint: string;
  fetchImpl: typeof fetch;
  sessionId?: string;
  protocolVersion?: string;
}

function isRpcResponse(value: unknown): value is JsonRpcResponse {
  return typeof value === "object" && value !== null && "jsonrpc" in value && "id" in value;
}

export function parseRpcBody(contentType: string, body: string): JsonRpcResponse {
  const candidates = contentType.includes("text/event-stream")
    ? body.split(/\r?\n\r?\n/).map((event) =>
        event
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n"),
      )
    : [body];
  for (const candidate of candidates) {
    if (candidate.trim() === "") continue;
    const parsed: unknown = JSON.parse(candidate);
    if (isRpcResponse(parsed)) return parsed;
  }
  throw new Error(`no JSON-RPC response in ${contentType} body: ${body.slice(0, 200)}`);
}

async function post(session: Session, payload: object): Promise<Response> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (session.protocolVersion) headers["MCP-Protocol-Version"] = session.protocolVersion;
  if (session.sessionId) headers["Mcp-Session-Id"] = session.sessionId;
  const response = await session.fetchImpl(session.endpoint, { method: "POST", headers, body: JSON.stringify(payload) });
  session.sessionId = response.headers.get("mcp-session-id") ?? session.sessionId;
  return response;
}

async function call(session: Session, id: number, method: string, params: object): Promise<unknown> {
  const response = await post(session, { jsonrpc: "2.0", id, method, params });
  if (!response.ok) throw new Error(`${method}: HTTP ${response.status}`);
  const rpc = parseRpcBody(response.headers.get("content-type") ?? "", await response.text());
  if (rpc.error) throw new Error(`${method}: ${rpc.error.code} ${rpc.error.message}`);
  return rpc.result;
}

function readInitializeResult(result: unknown): { protocolVersion: string; serverName: string } {
  if (typeof result !== "object" || result === null || !("protocolVersion" in result) || typeof result.protocolVersion !== "string") {
    throw new Error("initialize: the result has no protocolVersion");
  }
  const serverName =
    "serverInfo" in result &&
    typeof result.serverInfo === "object" &&
    result.serverInfo !== null &&
    "name" in result.serverInfo &&
    typeof result.serverInfo.name === "string"
      ? result.serverInfo.name
      : "(unnamed)";
  return { protocolVersion: result.protocolVersion, serverName };
}

function readToolNames(result: unknown): string[] {
  if (typeof result !== "object" || result === null || !("tools" in result) || !Array.isArray(result.tools)) {
    throw new Error("tools/list: the result has no tools array");
  }
  return result.tools.flatMap((tool: unknown) =>
    typeof tool === "object" && tool !== null && "name" in tool && typeof tool.name === "string" ? [tool.name] : [],
  );
}

export async function probeMcp(endpoint: string, fetchImpl: typeof fetch = fetch): Promise<McpProbe> {
  const session: Session = { endpoint, fetchImpl };
  const init = readInitializeResult(
    await call(session, 1, "initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "spinajs-docs-smoke", version: "1.0.0" },
    }),
  );
  session.protocolVersion = init.protocolVersion;
  const notified = await post(session, { jsonrpc: "2.0", method: "notifications/initialized" });
  if (!notified.ok) throw new Error(`notifications/initialized: HTTP ${notified.status}`);
  const tools = readToolNames(await call(session, 2, "tools/list", {}));
  return { serverName: init.serverName, protocolVersion: init.protocolVersion, tools };
}
