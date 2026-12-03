import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createFixtureRepo, type FixtureRepo } from './support/fixture-repo.ts';
import { waitForStderr } from './support/process.ts';
import { SERVER_BIN, textOf, waitUntilReady } from './support/stdio-client.ts';

function statusWithHost(url: URL, host: string): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: url.hostname, port: url.port, path: url.pathname, method: 'POST', headers: { host, 'content-type': 'application/json', accept: 'application/json, text/event-stream' } },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    );
    req.on('error', reject);
    req.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }));
  });
}

describe('HTTP server end to end', () => {
  let repo: FixtureRepo;
  let cacheDir: string;
  let child: ChildProcess;
  let url: URL;

  beforeAll(async () => {
    repo = await createFixtureRepo();
    cacheDir = await mkdtemp(join(tmpdir(), 'dl-cache-'));
    child = spawn(process.execPath, [SERVER_BIN, '--http', '--port', '0', '--repo', repo.root, '--cache-dir', cacheDir, '--no-watch'], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    const [, address = ''] = await waitForStderr(child, /listening on (http:\/\/127\.0\.0\.1:\d+\/mcp)/);
    url = new URL(address);
  }, 60_000);

  afterAll(async () => {
    child.kill();
    await once(child, 'exit');
    await repo.dispose();
    await rm(cacheDir, { recursive: true, force: true });
  });

  it('serves MCP over Streamable HTTP on the loopback address', async () => {
    const client = new Client({ name: 'local-http-test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(url));
    await waitUntilReady(client);
    expect((await client.listTools()).tools).toHaveLength(5);
    const text = textOf(await client.callTool({ name: 'get_page', arguments: { id: 'di/04-lifetimes' } }));
    expect(text).toContain('File: docs/di/04-lifetimes.md');
    await client.close();
  });

  it('reports index health', async () => {
    const response = await fetch(new URL('/mcp/health', url));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'ok', pageCount: 9 });
  });

  it('refuses a foreign Host header and answers 404 outside /mcp', async () => {
    expect(await statusWithHost(url, 'evil.example:1234')).toBe(403);
    expect((await fetch(new URL('/other', url))).status).toBe(404);
  });
});
