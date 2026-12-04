import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { fixtureIndex } from '@docs-platform/core/testing';
import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectStdio, textOf } from '../support/stdio-client.ts';

let dir: string;
let index: string;
let client: Client;

async function connect(extraArgs: string[] = []): Promise<Client> {
  return (await connectStdio(['--index', index, ...extraArgs])).client;
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dlx-index-'));
  index = join(dir, 'docs-index.json');
  await writeFile(index, JSON.stringify(await fixtureIndex()));
  client = await connect();
});

afterAll(async () => {
  await client.close();
  await rm(dir, { recursive: true, force: true });
});

describe('stdio tools/call execute', () => {
  it('is listed with the docs API declaration in its description', async () => {
    const tool = (await client.listTools()).tools.find((t) => t.name === 'execute');
    expect(tool?.description).toContain('declare const docs');
  });

  it('returns what the code returns', async () => {
    const result = await client.callTool({ name: 'execute', arguments: { code: 'return (await docs.packages()).length > 0;' } });
    expect(result.isError).not.toBe(true);
    expect(textOf(result)).toBe('true');
  });

  it("reports a syntax error with the agent's line", async () => {
    const result = await client.callTool({ name: 'execute', arguments: { code: 'const a = 1;\nconst = 2;' } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/^SyntaxError: .*\(line 2, column 7\)$/);
  });

  it('stops a CPU loop while other tools keep answering', async () => {
    const spinning = client.callTool({ name: 'execute', arguments: { code: 'while (true) {}' } });
    const started = performance.now();
    await client.callTool({ name: 'list_packages', arguments: {} });
    const listMs = performance.now() - started;
    const result = await spinning;
    expect(listMs).toBeLessThan(500);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe('LimitError: execution used more than 1000 ms of CPU');
  });

  it('has no network, no imports and no Node globals', async () => {
    const code = [
      'const probes = {};',
      'try { await fetch("https://example.com/"); probes.fetch = "reached"; } catch (e) { probes.fetch = "blocked"; }',
      'try { await new Function("return import(\'node:fs\')")(); probes.import = "reached"; } catch (e) { probes.import = "blocked"; }',
      'probes.globals = [typeof require, typeof process, typeof Buffer, typeof Deno].join(",");',
      'return probes;',
    ].join('\n');
    const result = await client.callTool({ name: 'execute', arguments: { code } });
    expect(textOf(result)).toBe('{"fetch":"blocked","import":"blocked","globals":"undefined,undefined,undefined,undefined"}');
  });

  it('is not offered with --no-execute', async () => {
    const plain = await connect(['--no-execute']);
    expect((await plain.listTools()).tools.map((t) => t.name)).not.toContain('execute');
    await plain.close();
  });
});
