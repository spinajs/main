import { z } from 'zod';

import type { Citations } from '../server/citations.ts';
import type { DocsFeature } from '../server/feature.ts';
import { MAX_SEARCH_LIMIT } from '../store/memory-store.ts';
import type { DocsStore, SearchHit } from '../store/types.ts';
import { unknownPackageMessage } from './messages.ts';
import { READ_ONLY, errorResult, textResult } from './results.ts';

const inputSchema = z.object({
  query: z.string().min(1).max(300).describe('Words to look for, e.g. "register service" or "transaction isolation level"'),
  package: z.string().min(1).optional().describe('Only search one package folder, e.g. "di" or "orm" (see list_packages)'),
  limit: z.number().int().min(1).max(MAX_SEARCH_LIMIT).optional().describe('Number of hits, default 8'),
});

export function renderHits(query: string, hits: readonly SearchHit[], store: DocsStore, citations: Citations): string {
  if (hits.length === 0) return `No results for "${query}". Try other words, or list_packages to browse.`;
  return hits
    .map((hit, i) => {
      const heading = hit.heading !== '' && hit.heading !== hit.title ? ` > ${hit.heading}` : '';
      const sourcePath = store.getPage(hit.pageId)?.sourcePath ?? '';
      return [
        `${String(i + 1)}. ${hit.title}${heading}`,
        `   id: ${hit.pageId}  section: ${hit.sectionSlug === '' ? '(page)' : hit.sectionSlug}  package: ${hit.package}`,
        ...citations.lines({ siteUrl: hit.siteUrl, sourcePath }).map((line) => `   ${line}`),
        `   ${hit.snippet}`,
      ].join('\n');
    })
    .join('\n\n');
}

export const searchDocsTool: DocsFeature = {
  name: 'search_docs',
  register(server, { store, citations }) {
    server.registerTool(
      'search_docs',
      {
        title: 'Search the SpinaJS docs',
        description:
          'Full-text search over every section of the SpinaJS documentation. Returns section hits with page id, ' +
          'section slug, source links and a snippet. Open a hit with get_section or get_page.',
        inputSchema,
        annotations: READ_ONLY,
      },
      ({ query, package: pkg, limit }) => {
        if (pkg !== undefined && !store.listPackages().some((info) => info.package === pkg)) {
          return errorResult(unknownPackageMessage(pkg, store));
        }
        const hits = store.search(query, { ...(pkg === undefined ? {} : { package: pkg }), ...(limit === undefined ? {} : { limit }) });
        return textResult(renderHits(query, hits, store, citations), { hits });
      },
    );
  },
};
