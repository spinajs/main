import { z } from 'zod';

import type { DocsFeature } from '../server/feature.ts';
import { unknownPageMessage } from './messages.ts';
import { takeWindow } from './output-window.ts';
import { READ_ONLY, errorResult, textResult, truncationNotice } from './results.ts';

const inputSchema = z.object({
  id: z
    .string()
    .describe('Page id such as "di/01-registering-services", "di" (package README) or "docs" (the docs home); a site URL or path works too'),
  offset: z.number().int().min(0).optional().describe('Character offset given by a previous truncated result'),
});

export const getPageTool: DocsFeature = {
  name: 'get_page',
  register(server, { store, info, limits, citations }) {
    server.registerTool(
      'get_page',
      {
        title: 'Read a SpinaJS docs page',
        description:
          'Returns one documentation page as Markdown with its source links. Long pages come in parts: the result ends with ' +
          'the offset to continue from and the section list for get_section.',
        inputSchema,
        annotations: READ_ONLY,
      },
      ({ id, offset }) => {
        const page = store.getPage(id);
        if (!page) return errorResult(unknownPageMessage(id, store));
        const window = takeWindow(page.markdown, offset ?? 0, limits.maxChars);
        const parts = [
          ...citations.lines({ siteUrl: page.siteUrl, sourcePath: page.sourcePath, rawSiteUrl: `${store.siteOrigin}${page.rawUrl}` }),
          `Page id: ${page.id} · package: ${page.package} · index commit: ${info.commit.slice(0, 12)}`,
          '',
          window.text,
        ];
        if (window.nextOffset !== undefined) parts.push('', truncationNotice('get_page', { id: page.id }, window, page.sections));
        return textResult(parts.join('\n'));
      },
    );
  },
};
