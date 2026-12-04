import { FACADE_LIMITS, type ExecuteLimits } from './limits.ts';

export const DOCS_API_METHODS = ['search', 'page', 'load', 'pages', 'packages'] as const;

export const DOCS_API_DECLARATION = [
  'declare const docs: {',
  `  /** Ranked full-text search over sections; each page once, best first. limit counts sections: default ${FACADE_LIMITS.searchDefault}, max ${FACADE_LIMITS.searchMax}. */`,
  '  search(query: string, opts?: { package?: string; limit?: number }): Promise<Page[]>;',
  '  /** One page by id, e.g. "orm/05-transactions"; a package README has the package name as id, e.g. "di". */',
  '  page(id: string): Promise<Page | undefined>;',
  `  /** Up to ${FACADE_LIMITS.loadMax} pages by id, in the given order; unknown ids are skipped. */`,
  '  load(ids: string[]): Promise<Page[]>;',
  '  /** Page summaries without content, optionally for one package. */',
  '  pages(opts?: { package?: string }): Promise<PageInfo[]>;',
  '  packages(): Promise<PackageInfo[]>;',
  '};',
  'interface PackageInfo { package: string; title: string; url: string; pageCount: number }',
  'interface PageInfo { id: string; title: string; package: string; url: string; rawUrl: string }',
  'interface Page extends PageInfo {',
  '  markdown: string;',
  '  /** Only on docs.search results. */',
  '  score?: number;',
  '  sections(): Section[];',
  '  section(slug: string): Section | undefined;',
  '  /** "ts" also matches "typescript", "js" "javascript", "sh" "bash". */',
  '  codeBlocks(lang?: string): CodeBlock[];',
  '  links(): Link[];',
  '  /** JSON of a Page is { id, title, package, url }: return page.markdown explicitly when you need it. */',
  '}',
  "/** A section's markdown includes its subsections. */",
  'interface Section { slug: string; heading: string; depth: number; parentSlug?: string; markdown: string; url: string }',
  'interface CodeBlock { lang: string; code: string; section?: string; url: string }',
  'interface Link { targetId: string; anchor?: string; url: string }',
].join('\n');

export function executeDescription(limits: ExecuteLimits): string {
  return [
    'Run JavaScript against the SpinaJS documentation in a sandbox; only the value your code returns comes back.',
    'Use it when an answer needs several pages (collect, filter, compare). For one page, get_page is cheaper.',
    '`code` is the body of an async function: `docs` and `console` are in scope, use await, and return a JSON-serialisable value.',
    `Results longer than ${limits.maxResultChars} characters are cut. No network, no imports, JavaScript only (no TypeScript syntax).`,
    `Limits per call: ${limits.cpuMs} ms CPU, ${limits.wallMs / 1000} s in total, ${limits.maxDocsCalls} docs calls. Every URL can be cited.`,
    '',
    '```ts',
    DOCS_API_DECLARATION,
    '```',
    '',
    'Example:',
    '```js',
    'const pages = await docs.search("transaction", { package: "orm" });',
    'return pages.flatMap((p) => p.codeBlocks("ts").filter((c) => c.code.includes("savepoint")).map((c) => ({ url: c.url, code: c.code })));',
    '```',
  ].join('\n');
}
