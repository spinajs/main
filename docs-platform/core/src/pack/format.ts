import type { IndexCodeBlock, IndexLink, IndexPackage, IndexPage } from '@docs-platform/model/index-types';
import type { Options, SearchOptions } from 'minisearch';

const MIB = 1024 * 1024;

export const PACK_FORMAT_VERSION = 1;
export const MANIFEST_PATH = 'manifest.json';
export const SEARCH_INDEX_PATH = 'search.json';
// Worker static assets are capped at 25 MiB per file; 8 MiB chunks leave room for growth.
export const PAGE_CHUNK_TARGET_BYTES = 8 * MIB;

export interface PackBudget {
  pagesBytes: number;
  searchBytes: number;
}

// ~1.6x the 2026-12 corpus; at this size a Worker isolate holds ~100 MB of its 128 MB.
export const DEFAULT_PACK_BUDGET: PackBudget = { pagesBytes: 20 * MIB, searchBytes: 12 * MIB };

export interface PackedSection {
  slug: string;
  heading: string;
  depth: number;
  parentSlug?: string;
  start: number;
  ownEnd: number;
  end: number;
}

export interface PackedPage {
  id: string;
  url: string;
  rawUrl: string;
  sourcePath: string;
  package: string;
  title: string;
  markdown: string;
  sections: PackedSection[];
  codeBlocks: IndexCodeBlock[];
  links: IndexLink[];
  status?: IndexPage['status'];
}

export interface PackedManifest {
  formatVersion: typeof PACK_FORMAT_VERSION;
  commit: string;
  generatedAt: string;
  siteOrigin: string;
  packages: IndexPackage[];
  pageChunks: string[];
  searchIndex: string;
  pageCount: number;
  sectionCount: number;
}

export interface SearchDocument {
  id: number;
  title: string;
  heading: string;
  text: string;
}

export const SEARCH_INDEX_OPTIONS: Options<SearchDocument> = {
  fields: ['title', 'heading', 'text'],
  storeFields: [],
  idField: 'id',
};

export const SEARCH_QUERY_OPTIONS: SearchOptions = {
  boost: { title: 3, heading: 2, text: 1 },
  prefix: (term) => term.length >= 4,
  fuzzy: (term) => (term.length >= 6 ? 0.2 : false),
  combineWith: 'OR',
};
