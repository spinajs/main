import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

import { SITE_CITATIONS, type Citations } from '../../src/server/citations.ts';
import { DEFAULT_OUTPUT_LIMITS, type DocsFeature, type DocsFeatureContext, type OutputLimits } from '../../src/server/feature.ts';
import { coreFeatures } from '../../src/server/features.ts';
import { createDocsMcpHandler } from '../../src/server/http.ts';
import type { DocsServerOptions } from '../../src/server/server.ts';
import { fixtureDocs } from './fixture-index.ts';

export type Era = 'legacy' | 'modern';

export interface ConnectOptions {
  limits?: OutputLimits;
  citations?: Citations;
  era?: Era;
  features?: readonly DocsFeature[];
  server?: DocsServerOptions;
}

export async function connectClient(options: ConnectOptions = {}): Promise<Client> {
  const docs = await fixtureDocs();
  const context: DocsFeatureContext = {
    store: docs.store,
    info: docs.info,
    limits: options.limits ?? DEFAULT_OUTPUT_LIMITS,
    citations: options.citations ?? SITE_CITATIONS,
  };
  const handler = createDocsMcpHandler(() => context, options.features ?? coreFeatures, options.server ?? {});
  const client = new Client(
    { name: 'core-test', version: '1.0.0' },
    options.era === 'modern' ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {},
  );
  const fetchHandler = (url: string | URL, init?: RequestInit): Promise<Response> => handler.fetch(new Request(url, init));
  await client.connect(new StreamableHTTPClientTransport(new URL('http://core.test/mcp'), { fetch: fetchHandler }));
  return client;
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

export function structuredOf(result: unknown): Record<string, unknown> {
  if (isRecord(result) && isRecord(result['structuredContent'])) return result['structuredContent'];
  throw new Error('no structuredContent');
}

function hitField(result: unknown, field: string): string[] {
  const hits = structuredOf(result)['hits'];
  if (!Array.isArray(hits)) throw new Error('no hits');
  const list: unknown[] = hits;
  return list.map((hit) => (isRecord(hit) && typeof hit[field] === 'string' ? hit[field] : ''));
}

export const hitPageIds = (result: unknown): string[] => hitField(result, 'pageId');
export const hitPackages = (result: unknown): string[] => hitField(result, 'package');
