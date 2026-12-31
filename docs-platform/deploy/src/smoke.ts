import { probeMcp } from "./mcp-client.ts";

export interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

export interface SmokeCheck {
  name: string;
  run(fetchImpl: typeof fetch): Promise<string>;
}

export interface SmokeOptions {
  origin: string;
  deepPage: string;
  rawPage: string;
  mcpEndpoint?: string;
  mcpOnly?: boolean;
  checkMcpProtocol?: boolean;
  checkCors?: boolean;
  /** The real site build: also checks security headers and the sitemap, which the placeholder lacks. */
  fullSite?: boolean;
  fetchImpl?: typeof fetch;
  attempts?: number;
  delayMs?: number;
}

export const EXPECTED_TOOLS = ["search_docs", "get_page", "get_section", "list_packages"] as const;

const SECURITY_HEADERS = [
  "content-security-policy",
  "x-content-type-options",
  "referrer-policy",
  "strict-transport-security",
] as const;

function pageCheck(origin: string, name: string, path: string, status: number, typePrefix: string): SmokeCheck {
  return {
    name,
    async run(fetchImpl) {
      const response = await fetchImpl(new URL(path, origin).href, { redirect: "manual" });
      const type = response.headers.get("content-type") ?? "";
      if (response.status !== status || !type.startsWith(typePrefix)) {
        throw new Error(`HTTP ${response.status} ${type}, expected ${status} ${typePrefix}`);
      }
      return `${status} ${path}`;
    },
  };
}

function siteChecks(options: SmokeOptions): SmokeCheck[] {
  const { origin, deepPage } = options;
  const checks: SmokeCheck[] = [
    pageCheck(origin, "docs home", "/docs/", 200, "text/html"),
    pageCheck(origin, "deep page", deepPage, 200, "text/html"),
    pageCheck(origin, "llms.txt", "/llms.txt", 200, "text/plain"),
    pageCheck(origin, "raw markdown", options.rawPage, 200, "text/markdown"),
    pageCheck(origin, "robots.txt", "/robots.txt", 200, "text/plain"),
    pageCheck(origin, "not found", `/__smoke-missing-${Date.now()}/`, 404, "text/html"),
    {
      name: "trailing slash redirect",
      async run(fetchImpl) {
        const response = await fetchImpl(new URL(deepPage.replace(/\/$/, ""), origin).href, { redirect: "manual" });
        const location = response.headers.get("location") ?? "";
        if (response.status < 301 || response.status > 308 || !location.endsWith(deepPage)) {
          throw new Error(`HTTP ${response.status} location "${location}", expected a redirect to ${deepPage}`);
        }
        return `${response.status} -> ${location}`;
      },
    },
  ];
  if (options.fullSite) {
    checks.push(pageCheck(origin, "product page", "/", 200, "text/html"), pageCheck(origin, "sitemap", "/sitemap-index.xml", 200, "application/xml"), {
      name: "security headers",
      async run(fetchImpl) {
        const response = await fetchImpl(new URL("/docs/", origin).href);
        const missing = SECURITY_HEADERS.filter((header) => !response.headers.has(header));
        if (missing.length > 0) throw new Error(`missing ${missing.join(", ")}`);
        const csp = response.headers.get("content-security-policy") ?? "";
        if (!csp.includes("'wasm-unsafe-eval'")) throw new Error("the CSP lacks 'wasm-unsafe-eval', Pagefind search would break");
        return `${SECURITY_HEADERS.length} headers present`;
      },
    });
  }
  return checks;
}

function mcpChecks(endpoint: string, options: SmokeOptions): SmokeCheck[] {
  const checks: SmokeCheck[] = [];
  if (options.checkMcpProtocol) {
    checks.push({
      name: "mcp initialize + tools/list",
      async run(fetchImpl) {
        const probe = await probeMcp(endpoint, fetchImpl);
        const missing = EXPECTED_TOOLS.filter((tool) => !probe.tools.includes(tool));
        if (missing.length > 0) throw new Error(`missing tools: ${missing.join(", ")}`);
        return `${probe.serverName}, protocol ${probe.protocolVersion}, ${probe.tools.length} tools`;
      },
    });
  }
  if (options.checkCors) {
    checks.push({
      name: "mcp CORS preflight",
      async run(fetchImpl) {
        const response = await fetchImpl(endpoint, {
          method: "OPTIONS",
          headers: {
            Origin: "https://client.example",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type, mcp-session-id",
          },
        });
        const allowOrigin = response.headers.get("access-control-allow-origin");
        if (response.status !== 204 || allowOrigin !== "*") {
          throw new Error(`HTTP ${response.status}, allow-origin ${allowOrigin ?? "(none)"}`);
        }
        return "204, allow-origin *";
      },
    });
  }
  return checks;
}

export function smokeChecks(options: SmokeOptions): SmokeCheck[] {
  if (options.mcpOnly && !options.mcpEndpoint) throw new Error("mcpOnly needs mcpEndpoint");
  return [
    ...(options.mcpOnly ? [] : siteChecks(options)),
    ...(options.mcpEndpoint ? mcpChecks(options.mcpEndpoint, options) : []),
  ];
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function runSmoke(options: SmokeOptions): Promise<CheckResult[]> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const attempts = options.attempts ?? 5;
  const delayMs = options.delayMs ?? 3000;
  const results: CheckResult[] = [];
  for (const check of smokeChecks(options)) {
    let result: CheckResult = { name: check.name, ok: false, detail: "not run" };
    // A fresh deployment can take a few seconds to reach every Cloudflare location.
    for (let attempt = 1; attempt <= attempts && !result.ok; attempt += 1) {
      try {
        result = { name: check.name, ok: true, detail: await check.run(fetchImpl) };
      } catch (error) {
        result = { name: check.name, ok: false, detail: error instanceof Error ? error.message : String(error) };
        if (attempt < attempts) await sleep(delayMs);
      }
    }
    results.push(result);
  }
  return results;
}
