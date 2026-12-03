import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

export const SERVER_BIN = resolve(dirname(fileURLToPath(import.meta.url)), '../../bin/spinajs-docs-mcp.mjs');

export interface StdioSession {
  client: Client;
  transport: StdioClientTransport;
  stderr(): string;
}

export async function connectStdio(args: string[]): Promise<StdioSession> {
  const transport = new StdioClientTransport({ command: process.execPath, args: [SERVER_BIN, ...args], stderr: 'pipe' });
  let log = '';
  transport.stderr?.on('data', (chunk: unknown) => {
    log += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
  });
  const client = new Client({ name: 'local-test', version: '1.0.0' });
  await client.connect(transport);
  return { client, transport, stderr: () => log };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function textOf(result: unknown): string {
  if (!isRecord(result) || !Array.isArray(result['content'])) return '';
  const blocks: unknown[] = result['content'];
  return blocks.map((block) => (isRecord(block) && typeof block['text'] === 'string' ? block['text'] : '')).join('\n');
}

export function isErrorResult(result: unknown): boolean {
  return isRecord(result) && result['isError'] === true;
}

export async function waitUntilReady(client: Client, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = await client.callTool({ name: 'list_packages', arguments: {} });
    if (!isErrorResult(result)) return;
    if (Date.now() > deadline) throw new Error(`docs index not ready: ${textOf(result)}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}
