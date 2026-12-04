import { createMcpHandler, type McpHttpHandler } from '@modelcontextprotocol/server';

import type { DocsFeature, DocsFeatureContext } from './feature.ts';
import { createDocsMcpServer, type DocsServerOptions } from './server.ts';

export interface DocsHandlerOptions extends DocsServerOptions {
  onerror?: (error: Error) => void;
}

/** Streamable HTTP, stateless: one server per request, built from the context of that moment. */
export function createDocsMcpHandler<C extends DocsFeatureContext>(
  context: () => C,
  features: readonly DocsFeature<C>[],
  options: DocsHandlerOptions = {},
): McpHttpHandler {
  const { onerror, ...serverOptions } = options;
  return createMcpHandler(() => createDocsMcpServer(context(), features, serverOptions), onerror === undefined ? {} : { onerror });
}
