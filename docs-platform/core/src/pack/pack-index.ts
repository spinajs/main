import type { DocsIndex, IndexPage } from '@docs-platform/model/index-types';
import MiniSearch from 'minisearch';

import { toPlainText } from '../text/plain-text.ts';
import {
  DEFAULT_PACK_BUDGET,
  MANIFEST_PATH,
  PACK_FORMAT_VERSION,
  PAGE_CHUNK_TARGET_BYTES,
  SEARCH_INDEX_OPTIONS,
  SEARCH_INDEX_PATH,
  type PackBudget,
  type PackedManifest,
  type PackedPage,
  type PackedSection,
  type SearchDocument,
} from './format.ts';

export interface PackOptions {
  budget?: PackBudget;
  chunkTargetBytes?: number;
}

export interface PackResult {
  manifest: PackedManifest;
  files: Map<string, string>;
  stats: { pagesBytes: number; searchBytes: number };
}

export class PackBudgetError extends Error {
  override name = 'PackBudgetError';
}

const encoder = new TextEncoder();
const byteLength = (text: string): number => encoder.encode(text).length;
const mib = (bytes: number): string => `${(bytes / 1048576).toFixed(1)} MiB`;

export function isDocsIndex(value: unknown): value is DocsIndex {
  return (
    typeof value === 'object' &&
    value !== null &&
    'version' in value &&
    value.version === 1 &&
    'pages' in value &&
    Array.isArray(value.pages) &&
    'packages' in value &&
    Array.isArray(value.packages)
  );
}

export function packIndex(index: DocsIndex, options: PackOptions = {}): PackResult {
  const budget = options.budget ?? DEFAULT_PACK_BUDGET;
  const pages = index.pages.map(packPage);
  const chunks = chunkPages(pages, options.chunkTargetBytes ?? PAGE_CHUNK_TARGET_BYTES);
  const searchJson = JSON.stringify(buildSearchIndex(pages));

  const pagesBytes = chunks.reduce((sum, chunk) => sum + byteLength(chunk), 0);
  const searchBytes = byteLength(searchJson);
  if (pagesBytes > budget.pagesBytes || searchBytes > budget.searchBytes) {
    throw new PackBudgetError(
      `Docs index exceeds its memory budget: pages ${mib(pagesBytes)} (max ${mib(budget.pagesBytes)}), ` +
        `search ${mib(searchBytes)} (max ${mib(budget.searchBytes)}).`,
    );
  }

  const files = new Map<string, string>();
  const pageChunks = chunks.map((chunk, i) => {
    const name = `pages-${String(i).padStart(3, '0')}.json`;
    files.set(name, chunk);
    return name;
  });
  files.set(SEARCH_INDEX_PATH, searchJson);

  const manifest: PackedManifest = {
    formatVersion: PACK_FORMAT_VERSION,
    commit: index.commit,
    generatedAt: index.generatedAt,
    siteOrigin: index.siteOrigin,
    packages: index.packages,
    pageChunks,
    searchIndex: SEARCH_INDEX_PATH,
    pageCount: pages.length,
    sectionCount: pages.reduce((count, page) => count + page.sections.length, 0),
  };
  files.set(MANIFEST_PATH, JSON.stringify(manifest));
  return { manifest, files, stats: { pagesBytes, searchBytes } };
}

export function packPage(page: IndexPage): PackedPage {
  let offset = 0;
  const spans = page.sections.map((section) => {
    const start = offset;
    offset += section.markdown.length;
    return { section, start, ownEnd: offset };
  });
  if (offset !== page.markdown.length) {
    throw new Error(`Page "${page.id}": sections do not partition the page markdown`);
  }

  const sections = spans.map(({ section, start, ownEnd }, i): PackedSection => {
    const next = spans.slice(i + 1).find((other) => other.section.depth > 0 && other.section.depth <= section.depth);
    const end = section.depth === 0 ? ownEnd : (next?.start ?? page.markdown.length);
    return {
      slug: section.slug,
      heading: section.heading,
      depth: section.depth,
      ...(section.parentSlug === undefined ? {} : { parentSlug: section.parentSlug }),
      start,
      ownEnd,
      end,
    };
  });

  return {
    id: page.id,
    url: page.url,
    rawUrl: page.rawUrl,
    sourcePath: page.sourcePath,
    package: page.package,
    title: page.title,
    markdown: page.markdown,
    sections,
    codeBlocks: page.codeBlocks,
    links: page.links,
    ...(page.status === undefined ? {} : { status: page.status }),
  };
}

export function sectionBody(markdown: string, section: PackedSection): string {
  const own = markdown.slice(section.start, section.ownEnd);
  if (section.depth === 0) return own;
  const lineEnd = own.indexOf('\n');
  return lineEnd === -1 ? '' : own.slice(lineEnd + 1);
}

function buildSearchIndex(pages: readonly PackedPage[]): MiniSearch<SearchDocument> {
  const documents: SearchDocument[] = [];
  for (const page of pages) {
    for (const section of page.sections) {
      documents.push({
        id: documents.length,
        title: page.title,
        heading: section.depth === 0 ? '' : section.heading,
        text: toPlainText(sectionBody(page.markdown, section)),
      });
    }
  }
  const index = new MiniSearch<SearchDocument>(SEARCH_INDEX_OPTIONS);
  index.addAll(documents);
  return index;
}

function chunkPages(pages: readonly PackedPage[], targetBytes: number): string[] {
  const chunks: string[] = [];
  let current: string[] = [];
  let size = 2;
  for (const page of pages) {
    const json = JSON.stringify(page);
    const bytes = byteLength(json) + 1;
    if (current.length > 0 && size + bytes > targetBytes) {
      chunks.push(`[${current.join(',')}]`);
      current = [];
      size = 2;
    }
    current.push(json);
    size += bytes;
  }
  if (current.length > 0 || chunks.length === 0) chunks.push(`[${current.join(',')}]`);
  return chunks;
}
