import type { IndexCodeBlock, IndexLink } from '@docs-platform/model/index-types';

export type CodeBlock = IndexCodeBlock;
export type PageLink = IndexLink;

export interface SectionInfo {
  slug: string;
  heading: string;
  depth: number;
  parentSlug?: string;
  /** Site path with anchor, e.g. "/di/01-registering-services/#how-it-works"; depth 0-1 sections link the page. */
  url: string;
  siteUrl: string;
}

export interface DocPage {
  id: string;
  url: string;
  siteUrl: string;
  rawUrl: string;
  sourcePath: string;
  package: string;
  title: string;
  markdown: string;
  /** Outline only; read a section's text with DocsStore.getSection. */
  sections: SectionInfo[];
  codeBlocks: CodeBlock[];
  links: PageLink[];
}

export interface DocSection extends SectionInfo {
  pageId: string;
  pageTitle: string;
  package: string;
  /** From the heading line to the next heading of the same or a higher level, subsections included. */
  markdown: string;
  subsections: SectionInfo[];
}

export interface SearchHit {
  pageId: string;
  title: string;
  package: string;
  sectionSlug: string;
  heading: string;
  url: string;
  siteUrl: string;
  snippet: string;
  score: number;
}

export interface PackageInfo {
  package: string;
  title: string;
  url: string;
  siteUrl: string;
  pageCount: number;
  kind?: string;
}

export interface IndexInfo {
  commit: string;
  generatedAt: string;
  siteOrigin: string;
  pageCount: number;
  sectionCount: number;
}

export interface StoreSearchOptions {
  package?: string;
  limit?: number;
}

export interface DocsStore {
  readonly siteOrigin: string;
  search(query: string, opts?: StoreSearchOptions): SearchHit[];
  getPage(id: string): DocPage | undefined;
  getSection(id: string, section: string): DocSection | undefined;
  listPackages(): PackageInfo[];
  pages(): Iterable<DocPage>;
}
