const html = (status: number) => new Response("<!doctype html><title>x</title>", { status, headers: { "Content-Type": "text/html" } });
const text = (type: string) => new Response("x", { headers: { "Content-Type": type } });

export const SECURE_HEADERS = {
  "Content-Type": "text/html",
  "Content-Security-Policy": "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Strict-Transport-Security": "max-age=31536000",
};

export function fakeSite(overrides: Record<string, () => Response> = {}): typeof fetch {
  const routes: Record<string, () => Response> = {
    "/docs/": () => html(200),
    "/di/01-registering-services/": () => html(200),
    "/di/01-registering-services": () =>
      new Response(null, { status: 307, headers: { Location: "/di/01-registering-services/" } }),
    "/llms.txt": () => text("text/plain; charset=utf-8"),
    "/di/01-registering-services.md": () => text("text/markdown; charset=utf-8"),
    "/robots.txt": () => text("text/plain"),
    "/sitemap-index.xml": () => text("application/xml"),
    ...overrides,
  };
  return (input, init) => {
    const { pathname } = new URL(new Request(input, init).url);
    const handler = routes[pathname];
    return Promise.resolve(handler ? handler() : html(404));
  };
}

export function rpcMethod(message: unknown): unknown {
  return typeof message === "object" && message !== null && "method" in message ? message.method : undefined;
}

export function fakeMcp(calls: Request[]): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    calls.push(request.clone());
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*" } });
    }
    const method = rpcMethod(await request.json());
    if (method === "initialize") {
      return new Response(
        'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"spinajs-docs","version":"1.0.0"}}}\n\n',
        { headers: { "Content-Type": "text/event-stream", "Mcp-Session-Id": "session-1" } },
      );
    }
    if (method === "notifications/initialized") return new Response(null, { status: 202 });
    if (method === "tools/list") {
      return Response.json({
        jsonrpc: "2.0",
        id: 2,
        result: { tools: [{ name: "search_docs" }, { name: "get_page" }, { name: "get_section" }, { name: "list_packages" }] },
      });
    }
    return new Response("unexpected", { status: 400 });
  };
}

export function route(site: typeof fetch, mcp: typeof fetch): typeof fetch {
  return (input, init) => {
    const { pathname } = new URL(new Request(input, init).url);
    return pathname === "/mcp" || pathname.startsWith("/mcp/") ? mcp(input, init) : site(input, init);
  };
}
