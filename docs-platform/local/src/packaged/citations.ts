import { anchorOf, type Citations } from '@docs-platform/core/server';

import { encodePath } from '../citations.ts';

export const SPINAJS_REPO_URL = 'https://github.com/spinajs/main';

export interface PackageCitationOptions {
  webUrl: string;
  /** Release commit: a permalink keeps working after the docs change on the branch. */
  commit: string;
  siteOrigin: string | undefined;
}

export function packageCitations(options: PackageCitationOptions): Citations {
  return {
    lines: ({ siteUrl, sourcePath }) => {
      const anchor = anchorOf(siteUrl);
      const hash = anchor === undefined ? '' : `#${anchor}`;
      const lines = [`GitHub: ${options.webUrl}/blob/${options.commit}/docs/${encodePath(sourcePath)}${hash}`];
      if (options.siteOrigin !== undefined) lines.push(`Source: ${siteUrl}`);
      return lines;
    },
  };
}
