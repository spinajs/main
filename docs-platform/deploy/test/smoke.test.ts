import { describe, expect, it } from "vitest";
import { runSmoke, type SmokeOptions } from "../src/smoke.ts";
import { SECURE_HEADERS, fakeMcp, fakeSite, route, rpcMethod } from "./fakes.ts";

const base: SmokeOptions = {
  origin: "https://docs.example.com",
  deepPage: "/di/01-registering-services/",
  rawPage: "/di/01-registering-services.md",
  attempts: 1,
  delayMs: 0,
};

const failed = (results: { name: string; ok: boolean }[]) => results.filter((r) => !r.ok).map((r) => r.name);

describe("runSmoke", () => {
  it("passes on a healthy placeholder site", async () => {
    const results = await runSmoke({ ...base, fetchImpl: fakeSite() });
    expect(failed(results)).toEqual([]);
    expect(results.map((r) => r.name)).toEqual([
      "docs home",
      "deep page",
      "llms.txt",
      "raw markdown",
      "robots.txt",
      "not found",
      "trailing slash redirect",
    ]);
  });

  it("fails when raw Markdown is served as plain text", async () => {
    const site = fakeSite({
      "/di/01-registering-services.md": () => new Response("x", { headers: { "Content-Type": "text/plain" } }),
    });
    expect(failed(await runSmoke({ ...base, fetchImpl: site }))).toEqual(["raw markdown"]);
  });

  it("fails without the trailing slash redirect", async () => {
    const site = fakeSite({
      "/di/01-registering-services": () => new Response("<p>x</p>", { headers: { "Content-Type": "text/html" } }),
    });
    expect(failed(await runSmoke({ ...base, fetchImpl: site }))).toEqual(["trailing slash redirect"]);
  });

  it("retries a check until the deployment answers", async () => {
    let calls = 0;
    const site = fakeSite({
      "/llms.txt": () => {
        calls += 1;
        return calls === 1
          ? new Response("", { status: 404 })
          : new Response("x", { headers: { "Content-Type": "text/plain" } });
      },
    });
    expect(failed(await runSmoke({ ...base, attempts: 2, fetchImpl: site }))).toEqual([]);
  });

  it("checks the MCP protocol and CORS through the site origin", async () => {
    const results = await runSmoke({
      ...base,
      mcpEndpoint: "https://docs.example.com/mcp",
      checkMcpProtocol: true,
      checkCors: true,
      fetchImpl: route(fakeSite(), fakeMcp([])),
    });
    expect(failed(results)).toEqual([]);
    expect(results.at(-2)?.name).toBe("mcp initialize + tools/list");
    expect(results.at(-1)?.name).toBe("mcp CORS preflight");
  });

  it("reports missing tools", async () => {
    const noTools: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const message: unknown = await request.json();
      if (rpcMethod(message) === "tools/list") {
        return Response.json({ jsonrpc: "2.0", id: 2, result: { tools: [{ name: "get_page" }] } });
      }
      return fakeMcp([])(request.url, { method: "POST", headers: request.headers, body: JSON.stringify(message) });
    };
    const results = await runSmoke({
      ...base,
      mcpEndpoint: "https://docs.example.com/mcp",
      mcpOnly: true,
      checkMcpProtocol: true,
      fetchImpl: noTools,
    });
    expect(results).toEqual([
      { name: "mcp initialize + tools/list", ok: false, detail: "missing tools: search_docs, get_section, list_packages" },
    ]);
  });

  it("checks security headers and the sitemap on the full site", async () => {
    const site = fakeSite({
      "/": () => new Response('<a href="/docs/">Docs</a>', { headers: SECURE_HEADERS }),
      "/docs/": () => new Response("<!doctype html>", { headers: SECURE_HEADERS }),
    });
    const results = await runSmoke({ ...base, fullSite: true, fetchImpl: site });
    expect(failed(results)).toEqual([]);
    expect(results.map((r) => r.name)).toContain("security headers");
    expect(results.map((r) => r.name)).toContain("sitemap");
  });

  it("fails the full site without a CSP and without the product page", async () => {
    expect(failed(await runSmoke({ ...base, fullSite: true, fetchImpl: fakeSite() }))).toEqual(["product page", "security headers"]);
  });
});
