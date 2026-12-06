import { fileURLToPath } from 'node:url';

import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const BIN = fileURLToPath(new URL('../../bin/spinajs-docs-mcp.mjs', import.meta.url));

export async function connectStdio(args = []) {
  const client = new Client({ name: 'docs-dlx-scripts', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [BIN, ...args], stderr: 'inherit' }));
  return client;
}

// The working-tree index builds in the background; tools answer with an error until it is ready.
export async function waitUntilReady(client, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = await client.callTool({ name: 'list_packages', arguments: {} });
    if (result.isError !== true) return;
    if (Date.now() > deadline) throw new Error(`docs index not ready: ${textOf(result)}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

export function textOf(result) {
  return (result.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
}

export function resultBytes(result) {
  return new TextEncoder().encode(JSON.stringify(result.content ?? [])).length;
}
