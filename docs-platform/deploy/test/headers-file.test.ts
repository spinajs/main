import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { cspDirectives, parseHeadersFile } from "../src/headers-file.ts";

const headersText = await readFile(new URL("../static/_headers", import.meta.url), "utf8");
const rules = parseHeadersFile(headersText);
const rule = (pattern: string) => rules.find((r) => r.pattern === pattern);
const header = (pattern: string, name: string) =>
  rule(pattern)?.headers.find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];

describe("parseHeadersFile", () => {
  it("parses patterns, headers and comments", () => {
    expect(parseHeadersFile("# c\n/a/*\n  X-A: 1\n  X-B: two: parts\n")).toEqual([
      { pattern: "/a/*", headers: [["X-A", "1"], ["X-B", "two: parts"]] },
    ]);
  });

  it("rejects a header before any pattern", () => {
    expect(() => parseHeadersFile("  X-A: 1\n")).toThrow(/before any URL pattern/);
  });
});

describe("static/_headers", () => {
  it("keeps Cache-Control and Content-Type off the catch-all rule", () => {
    // Cloudflare joins values of a header set by two matching rules, so these may live in one rule only.
    expect(header("/*", "Cache-Control")).toBeUndefined();
    expect(header("/*", "Content-Type")).toBeUndefined();
  });

  it("allows what Pagefind and Mermaid need and nothing remote except the analytics beacon", () => {
    const csp = cspDirectives(header("/*", "Content-Security-Policy") ?? "");
    expect(csp.get("script-src")).toEqual(["'self'", "'unsafe-inline'", "'wasm-unsafe-eval'", "https://static.cloudflareinsights.com"]);
    expect(csp.get("worker-src")).toEqual(["'self'", "blob:"]);
    expect(csp.get("style-src")).toEqual(["'self'", "'unsafe-inline'"]);
    expect(csp.get("connect-src")).toEqual(["'self'", "https://cloudflareinsights.com"]);
    expect(csp.get("frame-ancestors")).toEqual(["'none'"]);
    expect(csp.get("object-src")).toEqual(["'none'"]);
  });

  it("serves raw Markdown as UTF-8 Markdown, readable cross-origin", () => {
    expect(header("/*.md", "Content-Type")).toBe("text/markdown; charset=utf-8");
    expect(header("/*.md", "Access-Control-Allow-Origin")).toBe("*");
  });

  it("caches hashed files for a year", () => {
    for (const pattern of ["/_astro/*", "/pagefind/fragment/*", "/pagefind/index/*", "/pagefind/filter/*"]) {
      expect(header(pattern, "Cache-Control")).toBe("public, max-age=31536000, immutable");
    }
  });
});
