import { describe, expect, it } from "vitest";
import { parseRpcBody, probeMcp } from "../src/mcp-client.ts";
import { fakeMcp } from "./fakes.ts";

describe("parseRpcBody", () => {
  it("reads a JSON body", () => {
    expect(parseRpcBody("application/json", '{"jsonrpc":"2.0","id":2,"result":{"tools":[]}}')).toEqual({
      jsonrpc: "2.0",
      id: 2,
      result: { tools: [] },
    });
  });

  it("reads the first JSON-RPC message of an event stream", () => {
    const body = 'event: message\nid: 7\ndata: {"jsonrpc":"2.0",\ndata: "id":1,"result":{}}\n\n';
    expect(parseRpcBody("text/event-stream", body)).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
  });
});

describe("probeMcp", () => {
  it("initializes, then lists tools with the session id and negotiated version", async () => {
    const calls: Request[] = [];
    const probe = await probeMcp("https://docs.example.com/mcp", fakeMcp(calls));
    expect(probe).toEqual({
      serverName: "spinajs-docs",
      protocolVersion: "2025-06-18",
      tools: ["search_docs", "get_page", "get_section", "list_packages"],
    });
    expect(calls).toHaveLength(3);
    expect(calls[0]?.headers.get("mcp-protocol-version")).toBeNull();
    expect(calls[2]?.headers.get("mcp-session-id")).toBe("session-1");
    expect(calls[2]?.headers.get("mcp-protocol-version")).toBe("2025-06-18");
  });

  it("throws on a JSON-RPC error", async () => {
    const failing: typeof fetch = () =>
      Promise.resolve(Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32603, message: "boom" } }));
    await expect(probeMcp("https://docs.example.com/mcp", failing)).rejects.toThrow(/initialize: -32603 boom/);
  });
});
