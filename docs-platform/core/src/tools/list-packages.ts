import { z } from 'zod';

import type { DocsFeature } from '../server/feature.ts';
import { READ_ONLY, textResult } from './results.ts';

export const listPackagesTool: DocsFeature = {
  name: 'list_packages',
  register(server, { store, info }) {
    server.registerTool(
      'list_packages',
      {
        title: 'List SpinaJS docs packages',
        description:
          'Lists every documented package with its title, page count and site URL, plus the commit and time the docs index was built.',
        inputSchema: z.object({}),
        annotations: READ_ONLY,
      },
      () => {
        const packages = store.listPackages();
        const index = {
          commit: info.commit,
          generatedAt: info.generatedAt,
          siteOrigin: info.siteOrigin,
          pageCount: info.pageCount,
          sectionCount: info.sectionCount,
        };
        const text = [
          `SpinaJS docs index: ${String(index.pageCount)} pages, ${String(index.sectionCount)} sections, commit ${index.commit.slice(0, 12)}, built ${index.generatedAt}.`,
          '',
          ...packages.map((pkg) => `- ${pkg.package}${pkg.kind === undefined ? '' : ` [${pkg.kind}]`}: ${pkg.title} (${String(pkg.pageCount)} pages) ${pkg.siteUrl}`),
          '',
          'Pass a package name as search_docs { package } to search one package; a package README has the package name as its page id.',
        ].join('\n');
        return textResult(text, { index, packages });
      },
    );
  },
};
