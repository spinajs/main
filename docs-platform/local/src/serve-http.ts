import { createServer } from 'node:http';

import { createDocsMcpHandler } from '@docs-platform/core/server';
import type { LiveDocs } from '@docs-platform/core/store';
import { getRequestListener } from '@hono/node-server';
import { localhostHostValidation, localhostOriginValidation } from '@modelcontextprotocol/node';

import type { LocalFeatureContext } from './context.ts';
import { localFeatures } from './features.ts';
import { LOCAL_IDENTITY, type ServerIdentity } from './instructions.ts';

export const MCP_PATH = '/mcp';
export const HEALTH_PATH = '/mcp/health';
export const LOOPBACK_HOST = '127.0.0.1';

export interface HttpServerHandle {
  readonly url: string;
  close(): Promise<void>;
}

export function healthResponse(live: LiveDocs): Response {
  const { info } = live;
  return Response.json(
    {
      status: live.current ? 'ok' : 'building',
      commit: info.commit,
      generatedAt: info.generatedAt,
      pageCount: info.pageCount,
      sectionCount: info.sectionCount,
    },
    { headers: { 'cache-control': 'no-store' } },
  );
}

export async function serveDocsOverHttp(
  context: LocalFeatureContext,
  live: LiveDocs,
  port: number,
  identity: ServerIdentity = LOCAL_IDENTITY,
): Promise<HttpServerHandle> {
  const handler = createDocsMcpHandler(() => context, localFeatures, {
    ...identity,
    onerror: (error) => {
      context.log.error('mcp', error);
    },
  });
  const listener = getRequestListener((request: Request) => {
    const { pathname } = new URL(request.url);
    if (pathname === HEALTH_PATH) return healthResponse(live);
    if (pathname === MCP_PATH || pathname === `${MCP_PATH}/`) return handler.fetch(request);
    return new Response('Not found', { status: 404 });
  });
  // Loopback only, and Host/Origin checks against DNS rebinding from a browser page.
  const validHost = localhostHostValidation();
  const validOrigin = localhostOriginValidation();
  const server = createServer((req, res) => {
    if (!validHost(req, res) || !validOrigin(req, res)) return;
    void listener(req, res);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, LOOPBACK_HOST, () => {
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('The docs HTTP server has no TCP address');

  return {
    url: `http://${LOOPBACK_HOST}:${String(address.port)}${MCP_PATH}`,
    close: async () => {
      await handler.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}
