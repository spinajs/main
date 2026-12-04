import type { DocPage, DocsStore } from '../store/types.ts';
import type { CodeBlockData, LinkData, PackageData, PageData, PageInfoData, SectionData } from './api-types.ts';
import { FACADE_LIMITS } from './limits.ts';

export interface DocsCallTarget {
  call(method: string, args: readonly unknown[]): unknown;
}

// Arguments arrive from untrusted sandbox code, so every public method takes `unknown`.
export class DocsFacade implements DocsCallTarget {
  readonly #store: DocsStore;

  constructor(store: DocsStore) {
    this.#store = store;
  }

  search(query: unknown, opts?: unknown): PageData[] {
    const text = requireString(query, 'docs.search', 'query', FACADE_LIMITS.queryMaxChars);
    const options = optionalRecord(opts, 'docs.search');
    const pkg = optionalString(options?.['package'], 'docs.search', 'opts.package');
    const limit = clampLimit(options?.['limit']);
    // The store ranks sections; a page appears once, at the rank of its best section.
    const scores = new Map<string, number>();
    for (const hit of this.#store.search(text, pkg === undefined ? { limit } : { package: pkg, limit })) {
      if (!scores.has(hit.pageId)) scores.set(hit.pageId, hit.score);
    }
    const result: PageData[] = [];
    for (const [id, score] of scores) {
      const page = this.#store.getPage(id);
      if (page) result.push({ ...this.#toPageData(page), score });
    }
    return result;
  }

  page(id: unknown): PageData | undefined {
    const page = this.#store.getPage(requireString(id, 'docs.page', 'id', FACADE_LIMITS.idMaxChars));
    return page ? this.#toPageData(page) : undefined;
  }

  load(ids: unknown): PageData[] {
    if (!Array.isArray(ids) || !ids.every((id): id is string => typeof id === 'string')) {
      throw new TypeError('docs.load: ids must be an array of strings');
    }
    if (ids.length > FACADE_LIMITS.loadMax) {
      throw new RangeError(`docs.load: at most ${FACADE_LIMITS.loadMax} ids per call, got ${ids.length}`);
    }
    const result: PageData[] = [];
    for (const id of ids) {
      const page = this.#store.getPage(id);
      if (page) result.push(this.#toPageData(page));
    }
    return result;
  }

  pages(opts?: unknown): PageInfoData[] {
    const pkg = optionalString(optionalRecord(opts, 'docs.pages')?.['package'], 'docs.pages', 'opts.package');
    const result: PageInfoData[] = [];
    for (const page of this.#store.pages()) {
      if (pkg === undefined || page.package === pkg) result.push(this.#toInfo(page));
    }
    return result;
  }

  packages(): PackageData[] {
    return this.#store.listPackages().map((p) => ({ package: p.package, title: p.title, url: p.siteUrl, pageCount: p.pageCount }));
  }

  call(method: string, args: readonly unknown[]): unknown {
    switch (method) {
      case 'search':
        return this.search(args[0], args[1]);
      case 'page':
        return this.page(args[0]);
      case 'load':
        return this.load(args[0]);
      case 'pages':
        return this.pages(args[0]);
      case 'packages':
        return this.packages();
      default:
        throw new Error(`docs.${method} does not exist`);
    }
  }

  #toInfo(page: DocPage): PageInfoData {
    return {
      id: page.id,
      title: page.title,
      package: page.package,
      url: page.siteUrl,
      rawUrl: `${this.#store.siteOrigin}${page.rawUrl}`,
    };
  }

  // Section text, slugs and anchors come from the store so they match get_section and the site.
  #toPageData(page: DocPage): PageData {
    const sectionUrls = new Map(page.sections.map((s) => [s.slug, s.siteUrl]));
    const sections: SectionData[] = page.sections.map((s) => ({
      slug: s.slug,
      heading: s.heading,
      depth: s.depth,
      ...(s.parentSlug === undefined ? {} : { parentSlug: s.parentSlug }),
      markdown: this.#store.getSection(page.id, s.slug)?.markdown ?? '',
      url: s.siteUrl,
    }));
    const codeBlocks: CodeBlockData[] = page.codeBlocks.map((c) => ({
      lang: c.lang,
      code: c.code,
      ...(c.sectionSlug === undefined ? {} : { section: c.sectionSlug }),
      url: (c.sectionSlug === undefined ? undefined : sectionUrls.get(c.sectionSlug)) ?? page.siteUrl,
    }));
    const links: LinkData[] = [];
    for (const link of page.links) {
      const target = this.#store.getPage(link.targetId);
      if (!target) continue;
      links.push({
        targetId: link.targetId,
        ...(link.anchor === undefined ? {} : { anchor: link.anchor }),
        url: link.anchor === undefined ? target.siteUrl : `${target.siteUrl}#${link.anchor}`,
      });
    }
    return { ...this.#toInfo(page), markdown: page.markdown, sections, codeBlocks, links };
  }
}

function requireString(value: unknown, call: string, name: string, max: number): string {
  if (typeof value !== 'string') throw new TypeError(`${call}: ${name} must be a string`);
  if (value.length > max) throw new RangeError(`${call}: ${name} is longer than ${max} characters`);
  return value;
}

function optionalString(value: unknown, call: string, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new TypeError(`${call}: ${name} must be a string`);
  return value;
}

function optionalRecord(value: unknown, call: string): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${call}: opts must be an object`);
  return Object.fromEntries(Object.entries(value));
}

function clampLimit(value: unknown): number {
  if (value === undefined) return FACADE_LIMITS.searchDefault;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError('docs.search: opts.limit must be a number');
  return Math.max(1, Math.min(FACADE_LIMITS.searchMax, Math.floor(value)));
}
