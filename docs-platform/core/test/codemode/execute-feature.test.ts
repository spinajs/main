import variant from '@jitl/quickjs-wasmfile-release-sync';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';

import { cpuClockGuard } from '../../src/codemode/cpu-guard.ts';
import { createExecuteFeature } from '../../src/codemode/execute-feature.ts';
import { loadQuickJs } from '../../src/codemode/quickjs-module.ts';
import { QuickJsRunner } from '../../src/codemode/quickjs-runner.ts';
import { SITE_CITATIONS } from '../../src/server/citations.ts';
import { DEFAULT_OUTPUT_LIMITS, type DocsFeature, type DocsFeatureContext } from '../../src/server/feature.ts';
import { createDocsMcpHandler } from '../../src/server/http.ts';
import type { DocsStore } from '../../src/store/types.ts';
import { textOf } from '../support/client.ts';
import { createFixtureStore } from './fixture-store.ts';

const { quickjs } = await loadQuickJs(variant, { maxMemoryBytes: 64 * 1024 * 1024 });
const execute = createExecuteFeature({
  runnerFor: (docs) => new QuickJsRunner({ quickjs, docs, cpuGuard: cpuClockGuard(() => performance.now()) }),
});

// dl's connectClient always serves its fixture index; these tests need the code mode fixture store.
async function connectTestClient(options: { features: readonly DocsFeature[]; store: DocsStore }): Promise<Client> {
  const context: DocsFeatureContext = {
    store: options.store,
    info: { commit: 'fixture', generatedAt: '', siteOrigin: options.store.siteOrigin, pageCount: 3, sectionCount: 6 },
    limits: DEFAULT_OUTPUT_LIMITS,
    citations: SITE_CITATIONS,
  };
  const handler = createDocsMcpHandler(() => context, options.features);
  const client = new Client({ name: 'codemode-test', version: '1.0.0' });
  const fetchHandler = (url: string | URL, init?: RequestInit): Promise<Response> => handler.fetch(new Request(url, init));
  await client.connect(new StreamableHTTPClientTransport(new URL('http://codemode.test/mcp'), { fetch: fetchHandler }));
  return client;
}

describe('execute feature', () => {
  it('is listed, read-only, with the docs API declaration in its description', async () => {
    const client = await connectTestClient({ features: [execute], store: createFixtureStore() });
    const tool = (await client.listTools()).tools.find((t) => t.name === 'execute');
    expect(tool?.description).toContain('declare const docs');
    expect(tool?.inputSchema.properties).toHaveProperty('code');
    expect(tool?.annotations?.readOnlyHint).toBe(true);
    await client.close();
  });

  it('returns what the code returns', async () => {
    const client = await connectTestClient({ features: [execute], store: createFixtureStore() });
    const result = await client.callTool({ name: 'execute', arguments: { code: 'return (await docs.search("savepoint")).map((p) => p.url);' } });
    expect(result.isError).not.toBe(true);
    expect(textOf(result)).toBe('["https://docs.example.com/orm/05-transactions/"]');
    await client.close();
  });

  it("reports a syntax error with the agent's line, before any sandbox runs", async () => {
    const client = await connectTestClient({ features: [execute], store: createFixtureStore() });
    const result = await client.callTool({ name: 'execute', arguments: { code: 'const a = 1;\nconst = 2;' } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/^SyntaxError: .*\(line 2, column 7\)$/);
    await client.close();
  });

  it('reports a runtime error with console output', async () => {
    const client = await connectTestClient({ features: [execute], store: createFixtureStore() });
    const result = await client.callTool({ name: 'execute', arguments: { code: 'console.log("before");\nthrow new Error("boom");' } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/^Error: boom \(line 2(, column \d+)?\)\n--- console ---\nbefore$/);
    await client.close();
  });
});
