import { anchorOf, type Citations } from '@docs-platform/core/server';

export interface LocalCitationOptions {
  siteOrigin: string | undefined;
  webUrl: string | undefined;
  ref: string;
}

export const encodePath = (path: string): string => path.split('/').map(encodeURIComponent).join('/');

export function localCitations(options: LocalCitationOptions): Citations {
  return {
    lines: ({ siteUrl, sourcePath }) => {
      const anchor = anchorOf(siteUrl);
      const lines = [`File: docs/${sourcePath}`];
      if (options.webUrl !== undefined) {
        const hash = anchor === undefined ? '' : `#${anchor}`;
        lines.push(`GitHub: ${options.webUrl}/blob/${encodePath(options.ref)}/docs/${encodePath(sourcePath)}${hash}`);
      }
      if (options.siteOrigin !== undefined) lines.push(`Source: ${siteUrl}`);
      return lines;
    },
  };
}
