import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Citations } from '../src/server/citations.ts';
import { FIXTURE_COMMIT } from './support/fixture-index.ts';
import { connectClient, hitPackages, hitPageIds, isErrorResult, structuredOf, textOf } from './support/client.ts';

let client: Client;

beforeAll(async () => {
  client = await connectClient();
});

afterAll(async () => {
  await client.close();
});

describe('tools/list', () => {
  it('lists the four read-only tools', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(['get_page', 'get_section', 'list_packages', 'search_docs']);
    expect(tools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);
  });
});

describe('search_docs', () => {
  it('finds the registering page and cites site urls', async () => {
    const result = await client.callTool({ name: 'search_docs', arguments: { query: 'register service' } });
    expect(hitPageIds(result).slice(0, 3)).toContain('di/01-registering-services');
    expect(textOf(result)).toContain('Source: https://docs.example.com/di/01-registering-services/');
  });

  it('filters by package', async () => {
    const result = await client.callTool({ name: 'search_docs', arguments: { query: 'transaction', package: 'orm' } });
    expect(new Set(hitPackages(result))).toEqual(new Set(['orm']));
  });

  it('rejects an unknown package with close names', async () => {
    const result = await client.callTool({ name: 'search_docs', arguments: { query: 'x', package: 'dii' } });
    expect(isErrorResult(result)).toBe(true);
    expect(textOf(result)).toMatch(/Unknown package "dii".*di/s);
  });

  it('rejects a missing query through schema validation', async () => {
    const result = await client.callTool({ name: 'search_docs', arguments: {} });
    expect(isErrorResult(result)).toBe(true);
  });
});

describe('get_page', () => {
  it('returns the page with its citations and index commit', async () => {
    const text = textOf(await client.callTool({ name: 'get_page', arguments: { id: 'di/01-registering-services' } }));
    expect(text).toContain('Source: https://docs.example.com/di/01-registering-services/');
    expect(text).toContain('Raw Markdown: https://docs.example.com/di/01-registering-services.md');
    expect(text).toContain(FIXTURE_COMMIT.slice(0, 12));
    expect(text).toContain('## How it works');
  });

  it('suggests close ids for an unknown page', async () => {
    const result = await client.callTool({ name: 'get_page', arguments: { id: 'di/01-registering-service' } });
    expect(isErrorResult(result)).toBe(true);
    expect(textOf(result)).toContain('di/01-registering-services');
  });

  it('truncates long pages and continues from the offset', async () => {
    const limited = await connectClient({ limits: { maxChars: 200 } });
    const first = textOf(await limited.callTool({ name: 'get_page', arguments: { id: 'di/01-registering-services' } }));
    expect(first).toMatch(/\[Truncated: characters 0-\d+ of \d+/);
    const offset = Number(/"offset":(\d+)/.exec(first)?.[1]);
    expect(offset).toBeGreaterThan(0);
    const second = textOf(await limited.callTool({ name: 'get_page', arguments: { id: 'di/01-registering-services', offset } }));
    expect(second).toContain(`characters ${String(offset)}-`);
    await limited.close();
  });
});

describe('get_section', () => {
  it('returns a section with its subsections, found by heading text', async () => {
    const text = textOf(await client.callTool({ name: 'get_section', arguments: { id: 'di/01-registering-services', section: 'How it works' } }));
    expect(text).toContain('Source: https://docs.example.com/di/01-registering-services/#how-it-works');
    expect(text).toContain('### Keys are names');
    expect(text).not.toContain('## Replacing');
  });

  it('suggests close slugs for an unknown section', async () => {
    const result = await client.callTool({ name: 'get_section', arguments: { id: 'di/01-registering-services', section: 'how-it-work' } });
    expect(isErrorResult(result)).toBe(true);
    expect(textOf(result)).toContain('how-it-works');
  });
});

describe('list_packages', () => {
  it('lists packages with the index commit', async () => {
    const result = await client.callTool({ name: 'list_packages', arguments: {} });
    expect(structuredOf(result)['index']).toMatchObject({ commit: FIXTURE_COMMIT });
    expect(textOf(result)).toContain('- di [Core]:');
  });
});

describe('citations', () => {
  it('prints the host citation lines in pages, sections and hits', async () => {
    const files: Citations = { lines: ({ sourcePath, siteUrl }) => [`File: docs/${sourcePath}`, `Anchor: ${siteUrl.split('#')[1] ?? '(page)'}`] };
    const local = await connectClient({ citations: files });
    const page = textOf(await local.callTool({ name: 'get_page', arguments: { id: 'di/04-lifetimes' } }));
    const section = textOf(await local.callTool({ name: 'get_section', arguments: { id: 'di/04-lifetimes', section: 'singleton' } }));
    const hits = textOf(await local.callTool({ name: 'search_docs', arguments: { query: 'singleton' } }));
    expect(page).toContain('File: docs/di/04-lifetimes.md');
    expect(page).not.toContain('Source:');
    expect(section).toContain('Anchor: singleton');
    expect(hits).toContain('   File: docs/di/04-lifetimes.md');
    await local.close();
  });
});
