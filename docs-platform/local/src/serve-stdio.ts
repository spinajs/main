import { createDocsMcpServer } from '@docs-platform/core/server';
import { serveStdio, type StdioServerHandle } from '@modelcontextprotocol/server/stdio';

import type { LocalFeatureContext } from './context.ts';
import { localFeatures } from './features.ts';
import { LOCAL_IDENTITY, type ServerIdentity } from './instructions.ts';

// stdout carries the MCP stream; one console.log from any library would corrupt it.
export function routeConsoleToStderr(): void {
  const toStderr = (...args: unknown[]): void => {
    console.error(...args);
  };
  console.log = toStderr;
  console.info = toStderr;
  console.debug = toStderr;
}

export function serveDocsOverStdio(
  context: LocalFeatureContext,
  onClosed: () => void,
  identity: ServerIdentity = LOCAL_IDENTITY,
): StdioServerHandle {
  routeConsoleToStderr();
  const handle = serveStdio(() => createDocsMcpServer(context, localFeatures, identity), {
    onerror: (error) => {
      context.log.error('mcp', error);
    },
  });
  // The SDK closes its transport when stdin ends; watcher and build handles would keep the process alive.
  process.stdin.once('end', onClosed);
  process.stdin.once('close', onClosed);
  return handle;
}
