import { McpServer } from '@modelcontextprotocol/server';

import type { DocsFeature, DocsFeatureContext } from './feature.ts';

export const SERVER_NAME = 'spinajs-docs';

export const SERVER_INSTRUCTIONS =
  'Read-only access to the SpinaJS documentation. Start with search_docs; open a hit with get_section (id + section) ' +
  'or get_page (id). list_packages lists every package and the commit the index was built from. ' +
  'Cite the source URL of every page or section you use.';

export interface DocsServerOptions {
  instructions?: string;
  /** serverInfo.version; hosts that ship a release name it, the default only says which commit was indexed. */
  version?: string;
}

export function createDocsMcpServer<C extends DocsFeatureContext>(
  context: C,
  features: readonly DocsFeature<C>[],
  options: DocsServerOptions = {},
): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: options.version ?? `1.0.0+${context.info.commit.slice(0, 12)}` },
    { instructions: options.instructions ?? SERVER_INSTRUCTIONS },
  );
  for (const feature of features) feature.register(server, context);
  return server;
}
