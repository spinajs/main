import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { FIXTURE_COMMIT } from '@docs-platform/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PACKAGE_TEST_BIN, writePackedFixture } from '../support/packed-fixture.ts';
import { waitForStderr } from '../support/process.ts';
import { isErrorResult, textOf } from '../support/stdio-client.ts';

function cleanEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
  return { ...env, ...extra };
}

describe('package mode over stdio', () => {
  let sandbox = '';
  let client: Client;
  let stderr = '';

  beforeAll(async () => {
    sandbox = await realpath(await mkdtemp(join(tmpdir(), 'dp-package-')));
    const indexDir = join(sandbox, 'index');
    await writePackedFixture(indexDir);
    const app = join(sandbox, 'app');
    await mkdir(join(app, 'node_modules', '@spinajs', 'di'), { recursive: true });
    await writeFile(join(app, 'node_modules', '@spinajs', 'di', 'package.json'), JSON.stringify({ name: '@spinajs/di', version: '4.1.2' }));
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [PACKAGE_TEST_BIN, '--project', app],
      env: cleanEnv({ TEST_INDEX_DIR: indexDir, TEST_PACKAGE_ROOT: join(sandbox, 'pkg'), TEST_PACKAGE_VERSION: '4.0.3' }),
      stderr: 'pipe',
    });
    transport.stderr?.on('data', (chunk: unknown) => {
      stderr += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
    });
    client = new Client({ name: 'package-test', version: '1.0.0' });
    await client.connect(transport);
  }, 60_000);

  afterAll(async () => {
    await client.close();
    await rm(sandbox, { recursive: true, force: true });
  });

  it('reports the package version and the indexed commit', () => {
    expect(client.getServerVersion()?.version).toBe(`4.0.3+${FIXTURE_COMMIT.slice(0, 12)}`);
  });

  it('serves the bundled index at once, with execute', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(['execute', 'get_page', 'get_section', 'list_packages', 'search_docs']);
    const result = await client.callTool({ name: 'list_packages', arguments: {} });
    expect(isErrorResult(result)).toBe(false);
  });

  it('cites GitHub permalinks at the release commit, no file and no placeholder site', async () => {
    const result = await client.callTool({ name: 'search_docs', arguments: { query: 'register service' } });
    const text = textOf(result);
    expect(text).toContain(`GitHub: https://github.com/spinajs/main/blob/${FIXTURE_COMMIT}/docs/`);
    expect(text).not.toContain('File: docs/');
    expect(text).not.toContain('Source: https://docs.example.com');
  });

  it('warns on stderr that the project runs another version', () => {
    expect(stderr).toMatch(/warn .*4\.0\.3.*@spinajs 4\.1\.2/);
    expect(stderr).toContain('install @spinajs/docs-mcp@~4.1');
  });
});

describe('package mode over HTTP', () => {
  let sandbox = '';
  let child: ChildProcess;
  let url: URL;

  beforeAll(async () => {
    sandbox = await realpath(await mkdtemp(join(tmpdir(), 'dp-package-http-')));
    const indexDir = join(sandbox, 'index');
    await writePackedFixture(indexDir);
    child = spawn(process.execPath, [PACKAGE_TEST_BIN, '--http', '--port', '0', '--project', sandbox], {
      env: cleanEnv({ TEST_INDEX_DIR: indexDir, TEST_PACKAGE_ROOT: join(sandbox, 'pkg'), TEST_PACKAGE_VERSION: '4.0.3' }),
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    const [, address = ''] = await waitForStderr(child, /listening on (http:\/\/127\.0\.0\.1:\d+\/mcp)/);
    url = new URL(address);
  }, 60_000);

  afterAll(async () => {
    child.kill();
    await once(child, 'exit');
    await rm(sandbox, { recursive: true, force: true });
  });

  it('reports the package identity over Streamable HTTP', async () => {
    const client = new Client({ name: 'package-http-test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(url));
    expect(client.getServerVersion()?.version).toBe(`4.0.3+${FIXTURE_COMMIT.slice(0, 12)}`);
    expect(client.getInstructions()).toContain('SpinaJS 4.0.3 documentation');
    await client.close();
  });
});

function stderrOf(value: unknown): string {
  return typeof value === 'object' && value !== null && 'stderr' in value ? String(value.stderr) : '';
}

describe('package mode flags', () => {
  it('exits 2 with the checkout command for --repo', async () => {
    const run = promisify(execFile);
    const failure: unknown = await run(process.execPath, [PACKAGE_TEST_BIN, '--repo', '.']).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 2 });
    expect(stderrOf(failure)).toContain('docs-platform/local/bin/spinajs-docs-mcp.mjs');
  });
});
