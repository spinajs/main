export interface CitationTarget {
  /** Absolute site URL, with the anchor for a section. */
  siteUrl: string;
  /** Relative to docs/, e.g. "di/01-registering-services.md". */
  sourcePath: string;
  /** Absolute URL of the raw Markdown; pages only. */
  rawSiteUrl?: string;
}

export interface Citations {
  lines(target: CitationTarget): string[];
}

export const SITE_CITATIONS: Citations = {
  lines: ({ siteUrl, rawSiteUrl }) => [`Source: ${siteUrl}`, ...(rawSiteUrl === undefined ? [] : [`Raw Markdown: ${rawSiteUrl}`])],
};

export function anchorOf(siteUrl: string): string | undefined {
  const at = siteUrl.indexOf('#');
  return at === -1 ? undefined : siteUrl.slice(at + 1);
}
