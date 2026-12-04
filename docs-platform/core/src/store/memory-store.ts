import MiniSearch, { type SearchResult } from 'minisearch';

import {
  SEARCH_INDEX_OPTIONS,
  SEARCH_QUERY_OPTIONS,
  type PackedManifest,
  type PackedPage,
  type PackedSection,
  type SearchDocument,
} from '../pack/format.ts';
import { sectionBody } from '../pack/pack-index.ts';
import { toPlainText } from '../text/plain-text.ts';
import { normalizePageId, sectionKey } from './ids.ts';
import { makeSnippet } from './snippet.ts';
import type {
  DocPage,
  DocSection,
  DocsStore,
  IndexInfo,
  PackageInfo,
  SearchHit,
  SectionInfo,
  StoreSearchOptions,
} from './types.ts';

export const DEFAULT_SEARCH_LIMIT = 8;
export const MAX_SEARCH_LIMIT = 25;
export const MAX_HITS_PER_PAGE = 2;

export interface LoadedDocs {
  store: DocsStore;
  info: IndexInfo;
}

interface SectionRef {
  page: PackedPage;
  section: PackedSection;
}

export function createDocsStore(manifest: PackedManifest, pages: readonly PackedPage[], searchIndexJson: string): LoadedDocs {
  const index = MiniSearch.loadJSON<SearchDocument>(searchIndexJson, SEARCH_INDEX_OPTIONS);
  return {
    store: new MemoryDocsStore(manifest, pages, index),
    info: {
      commit: manifest.commit,
      generatedAt: manifest.generatedAt,
      siteOrigin: manifest.siteOrigin,
      pageCount: manifest.pageCount,
      sectionCount: manifest.sectionCount,
    },
  };
}

class MemoryDocsStore implements DocsStore {
  readonly siteOrigin: string;
  private readonly index: MiniSearch<SearchDocument>;
  private readonly packedById = new Map<string, PackedPage>();
  private readonly pagesById = new Map<string, DocPage>();
  // Position i is search document i: the pack step numbers sections in this same walk order.
  private readonly refs: SectionRef[] = [];
  private readonly packages: PackageInfo[];

  constructor(manifest: PackedManifest, pages: readonly PackedPage[], index: MiniSearch<SearchDocument>) {
    this.siteOrigin = manifest.siteOrigin;
    this.index = index;
    for (const page of pages) {
      this.packedById.set(page.id, page);
      this.pagesById.set(page.id, this.toDocPage(page));
      for (const section of page.sections) this.refs.push({ page, section });
    }
    if (pages.length !== manifest.pageCount || this.refs.length !== manifest.sectionCount || index.documentCount !== this.refs.length) {
      throw new Error('Docs index files are inconsistent; rebuild the index');
    }
    this.packages = manifest.packages.map((pkg) => ({ ...pkg, siteUrl: this.siteUrl(pkg.url) }));
  }

  search(query: string, opts: StoreSearchOptions = {}): SearchHit[] {
    const text = query.trim();
    if (text === '') return [];
    const limit = Math.min(Math.max(Math.trunc(opts.limit ?? DEFAULT_SEARCH_LIMIT), 1), MAX_SEARCH_LIMIT);
    const pkg = opts.package;
    const results =
      pkg === undefined
        ? this.index.search(text, SEARCH_QUERY_OPTIONS)
        : this.index.search(text, { ...SEARCH_QUERY_OPTIONS, filter: (result) => this.refAt(result.id)?.page.package === pkg });

    const perPage = new Map<string, number>();
    const hits: SearchHit[] = [];
    for (const result of results) {
      const ref = this.refAt(result.id);
      if (!ref) continue;
      const seen = perPage.get(ref.page.id) ?? 0;
      if (seen >= MAX_HITS_PER_PAGE) continue;
      perPage.set(ref.page.id, seen + 1);
      hits.push(this.toHit(ref, result));
      if (hits.length >= limit) break;
    }
    return hits;
  }

  getPage(id: string): DocPage | undefined {
    return this.pagesById.get(normalizePageId(id, this.siteOrigin));
  }

  getSection(id: string, section: string): DocSection | undefined {
    const page = this.packedById.get(normalizePageId(id, this.siteOrigin));
    if (!page) return undefined;
    const key = sectionKey(section);
    const found =
      page.sections.find((candidate) => candidate.slug === key.slug) ??
      page.sections.find((candidate) => sectionKey(candidate.heading).loose === key.loose || sectionKey(candidate.slug).loose === key.loose);
    if (!found) return undefined;
    return {
      ...this.toSectionInfo(page, found),
      pageId: page.id,
      pageTitle: page.title,
      package: page.package,
      markdown: page.markdown.slice(found.start, found.end),
      subsections: page.sections
        .filter((candidate) => candidate.start >= found.ownEnd && candidate.start < found.end)
        .map((candidate) => this.toSectionInfo(page, candidate)),
    };
  }

  listPackages(): PackageInfo[] {
    return this.packages;
  }

  pages(): Iterable<DocPage> {
    return this.pagesById.values();
  }

  private refAt(id: unknown): SectionRef | undefined {
    return typeof id === 'number' ? this.refs[id] : undefined;
  }

  private toHit({ page, section }: SectionRef, result: SearchResult): SearchHit {
    const info = this.toSectionInfo(page, section);
    return {
      pageId: page.id,
      title: page.title,
      package: page.package,
      sectionSlug: section.slug,
      heading: section.heading,
      url: info.url,
      siteUrl: info.siteUrl,
      snippet: makeSnippet(toPlainText(sectionBody(page.markdown, section)), result.terms),
      score: Math.round(result.score * 100) / 100,
    };
  }

  private toDocPage(page: PackedPage): DocPage {
    return {
      id: page.id,
      url: page.url,
      siteUrl: this.siteUrl(page.url),
      rawUrl: page.rawUrl,
      sourcePath: page.sourcePath,
      package: page.package,
      title: page.title,
      markdown: page.markdown,
      sections: page.sections.map((section) => this.toSectionInfo(page, section)),
      codeBlocks: page.codeBlocks,
      links: page.links,
    };
  }

  private toSectionInfo(page: PackedPage, section: PackedSection): SectionInfo {
    const url = section.depth <= 1 ? page.url : `${page.url}#${section.slug}`;
    return {
      slug: section.slug,
      heading: section.heading,
      depth: section.depth,
      ...(section.parentSlug === undefined ? {} : { parentSlug: section.parentSlug }),
      url,
      siteUrl: this.siteUrl(url),
    };
  }

  private siteUrl(path: string): string {
    return `${this.siteOrigin}${path}`;
  }
}
