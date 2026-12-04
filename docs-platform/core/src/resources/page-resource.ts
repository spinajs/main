import { ResourceNotFoundError, ResourceTemplate } from '@modelcontextprotocol/server';

import type { DocsFeature } from '../server/feature.ts';

export const PAGE_URI_PREFIX = 'docs://';

export const pageResource: DocsFeature = {
  name: 'docs-page',
  register(server, { store }) {
    server.registerResource(
      'docs-page',
      new ResourceTemplate(`${PAGE_URI_PREFIX}{+id}`, {
        list: () => ({
          resources: [...store.pages()].map((page) => ({
            uri: `${PAGE_URI_PREFIX}${page.id}`,
            name: page.id,
            title: page.title,
            mimeType: 'text/markdown',
          })),
        }),
      }),
      {
        title: 'SpinaJS docs page',
        description: 'One documentation page as Markdown, e.g. docs://di/01-registering-services',
        mimeType: 'text/markdown',
      },
      (uri, variables) => {
        const id = variables['id'];
        const page = typeof id === 'string' ? store.getPage(id) : undefined;
        if (!page) throw new ResourceNotFoundError(uri.href);
        return { contents: [{ uri: uri.href, mimeType: 'text/markdown', text: `<!-- ${page.siteUrl} -->\n${page.markdown}` }] };
      },
    );
  },
};
