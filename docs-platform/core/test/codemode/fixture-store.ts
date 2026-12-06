import type {
  CodeBlock,
  DocPage,
  DocSection,
  DocsStore,
  PackageInfo,
  PageLink,
  SearchHit,
  SectionInfo,
  StoreSearchOptions,
} from '../../src/store/types.ts';

export const FIXTURE_ORIGIN = 'https://docs.example.com';

export interface FixtureStore extends DocsStore {
  searchCalls: { query: string; opts?: StoreSearchOptions }[];
}

interface FixtureSection {
  slug: string;
  heading: string;
  depth: number;
  parentSlug?: string;
  markdown: string;
}

interface FixturePage {
  id: string;
  url: string;
  rawUrl: string;
  sourcePath: string;
  package: string;
  title: string;
  markdown: string;
  sections: FixtureSection[];
  codeBlocks: CodeBlock[];
  links: PageLink[];
}

const TRANSACTIONS = '# Transactions\n\n## Savepoints\n\nUse a savepoint.\n\n## Isolation levels\n\nRead committed.\n';
const ORM = '# ORM\n\nSee transactions.\n';
const DI = '# Dependency injection\n\n## Scopes\n\nSingleton and transient.\n';

const PAGES: FixturePage[] = [
  {
    id: 'orm/05-transactions',
    url: '/orm/05-transactions/',
    rawUrl: '/orm/05-transactions.md',
    sourcePath: 'orm/05-transactions.md',
    package: 'orm',
    title: 'Transactions',
    markdown: TRANSACTIONS,
    sections: [
      { slug: 'transactions', heading: 'Transactions', depth: 1, markdown: TRANSACTIONS },
      { slug: 'savepoints', heading: 'Savepoints', depth: 2, parentSlug: 'transactions', markdown: '## Savepoints\n\nUse a savepoint.\n' },
      { slug: 'isolation-levels', heading: 'Isolation levels', depth: 2, parentSlug: 'transactions', markdown: '## Isolation levels\n\nRead committed.\n' },
    ],
    codeBlocks: [
      { lang: 'ts', code: "await db.transaction(async (tx) => { await tx.savepoint('a'); });", sectionSlug: 'savepoints' },
      { lang: 'bash', code: 'npm install @spinajs/orm' },
    ],
    links: [{ targetId: 'di', anchor: 'scopes' }, { targetId: 'missing/page' }],
  },
  {
    id: 'orm',
    url: '/orm/',
    rawUrl: '/orm/README.md',
    sourcePath: 'orm/README.md',
    package: 'orm',
    title: 'ORM',
    markdown: ORM,
    sections: [{ slug: 'orm', heading: 'ORM', depth: 1, markdown: ORM }],
    codeBlocks: [],
    links: [{ targetId: 'orm/05-transactions' }],
  },
  {
    id: 'di',
    url: '/di/',
    rawUrl: '/di/README.md',
    sourcePath: 'di/README.md',
    package: 'di',
    title: 'Dependency injection',
    markdown: DI,
    sections: [
      { slug: 'dependency-injection', heading: 'Dependency injection', depth: 1, markdown: DI },
      { slug: 'scopes', heading: 'Scopes', depth: 2, parentSlug: 'dependency-injection', markdown: '## Scopes\n\nSingleton and transient.\n' },
    ],
    codeBlocks: [{ lang: 'typescript', code: 'DI.register(Foo).asSelf();', sectionSlug: 'scopes' }],
    links: [],
  },
];

function sectionInfo(page: FixturePage, section: FixtureSection): SectionInfo {
  const url = section.depth <= 1 ? page.url : `${page.url}#${section.slug}`;
  return {
    slug: section.slug,
    heading: section.heading,
    depth: section.depth,
    ...(section.parentSlug === undefined ? {} : { parentSlug: section.parentSlug }),
    url,
    siteUrl: `${FIXTURE_ORIGIN}${url}`,
  };
}

function toDocPage(page: FixturePage): DocPage {
  return {
    id: page.id,
    url: page.url,
    siteUrl: `${FIXTURE_ORIGIN}${page.url}`,
    rawUrl: page.rawUrl,
    sourcePath: page.sourcePath,
    package: page.package,
    title: page.title,
    markdown: page.markdown,
    sections: page.sections.map((section) => sectionInfo(page, section)),
    codeBlocks: page.codeBlocks,
    links: page.links,
  };
}

// Mirrors dl's memory store contract: section-level hits, outline-only page sections.
export function createFixtureStore(): FixtureStore {
  const fixtures = new Map(PAGES.map((page) => [page.id, page]));
  const docPages = PAGES.map(toDocPage);
  const docsById = new Map(docPages.map((page) => [page.id, page]));
  const searchCalls: FixtureStore['searchCalls'] = [];
  const packages: PackageInfo[] = [
    { package: 'di', title: 'di', url: '/di/', siteUrl: `${FIXTURE_ORIGIN}/di/`, pageCount: 1 },
    { package: 'orm', title: 'orm', url: '/orm/', siteUrl: `${FIXTURE_ORIGIN}/orm/`, pageCount: 2 },
  ];
  return {
    siteOrigin: FIXTURE_ORIGIN,
    searchCalls,
    search(query: string, opts?: StoreSearchOptions): SearchHit[] {
      searchCalls.push(opts === undefined ? { query } : { query, opts });
      const needle = query.toLowerCase();
      const hits: SearchHit[] = [];
      for (const page of PAGES) {
        if (opts?.package !== undefined && page.package !== opts.package) continue;
        for (const section of page.sections) {
          const score = section.markdown.toLowerCase().split(needle).length - 1;
          if (score === 0) continue;
          const info = sectionInfo(page, section);
          hits.push({
            pageId: page.id,
            title: page.title,
            package: page.package,
            sectionSlug: section.slug,
            heading: section.heading,
            url: info.url,
            siteUrl: info.siteUrl,
            snippet: section.markdown.slice(0, 80),
            score,
          });
        }
      }
      return hits.sort((a, b) => b.score - a.score).slice(0, opts?.limit ?? 8);
    },
    getPage(id: string): DocPage | undefined {
      return docsById.get(id);
    },
    getSection(id: string, slug: string): DocSection | undefined {
      const page = fixtures.get(id);
      const found = page?.sections.find((section) => section.slug === slug);
      if (page === undefined || found === undefined) return undefined;
      return {
        ...sectionInfo(page, found),
        pageId: page.id,
        pageTitle: page.title,
        package: page.package,
        markdown: found.markdown,
        subsections: page.sections.filter((s) => s.parentSlug === found.slug).map((s) => sectionInfo(page, s)),
      };
    },
    listPackages(): PackageInfo[] {
      return packages;
    },
    pages(): Iterable<DocPage> {
      return docPages;
    },
  };
}
