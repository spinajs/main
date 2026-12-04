import { z } from 'zod';

import type { DocsFeature } from '../server/feature.ts';
import { unknownPageMessage, unknownSectionMessage } from './messages.ts';
import { takeWindow } from './output-window.ts';
import { READ_ONLY, errorResult, textResult, truncationNotice } from './results.ts';

const inputSchema = z.object({
  id: z.string().describe('Page id, e.g. "di/01-registering-services"'),
  section: z.string().min(1).describe('Section slug ("how-it-works"), anchor ("#how-it-works") or heading text ("How it works")'),
  offset: z.number().int().min(0).optional().describe('Character offset given by a previous truncated result'),
});

export const getSectionTool: DocsFeature = {
  name: 'get_section',
  register(server, { store, info, limits, citations }) {
    server.registerTool(
      'get_section',
      {
        title: 'Read one section of a SpinaJS docs page',
        description:
          'Returns one section (its subsections included) as Markdown with its source links and anchor. ' +
          'Section slugs come from search_docs hits or the get_page section list.',
        inputSchema,
        annotations: READ_ONLY,
      },
      ({ id, section, offset }) => {
        const page = store.getPage(id);
        if (!page) return errorResult(unknownPageMessage(id, store));
        const found = store.getSection(page.id, section);
        if (!found) return errorResult(unknownSectionMessage(page, section));
        const window = takeWindow(found.markdown, offset ?? 0, limits.maxChars);
        const parts = [
          ...citations.lines({ siteUrl: found.siteUrl, sourcePath: page.sourcePath }),
          `Page: ${found.pageTitle} (id ${found.pageId}) · section: ${found.slug} · index commit: ${info.commit.slice(0, 12)}`,
          '',
          window.text,
        ];
        if (window.nextOffset !== undefined) {
          parts.push('', truncationNotice('get_section', { id: found.pageId, section: found.slug }, window, found.subsections));
        }
        return textResult(parts.join('\n'));
      },
    );
  },
};
