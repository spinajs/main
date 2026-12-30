import { relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseMarkdown } from '@docs-platform/model/content-rules';
import { packageReadmeProblems } from '@docs-platform/model/package-readme';
import { INDEX_SOURCE, packageKinds, parseIndexGroups, type PackageKind } from '@docs-platform/model/index-groups';
import { parseIndexPage } from '@docs-platform/model/index-page';
import { templateOf, type PageTemplate } from '@docs-platform/model/page-template';
import { readRootStatus, type StatusLine } from '@docs-platform/model/markdown-conventions';
import { readPackageFacts, type PackageFacts } from '@docs-platform/model/package-facts';
import type { Loader, LoaderContext } from 'astro/loaders';
import { readSiteSettings, resolveRepoRef, type SiteSettings } from '../env.ts';
import { mermaidAsCode, mermaidBlocks, mermaidCacheFor, prerenderDiagrams, readDiagram } from '../markdown/mermaid.ts';
import { playwrightRenderBatch } from '../markdown/mermaid-render.ts';
import { breadcrumbOf, type Crumb } from '../navigation/breadcrumb.ts';
import { DIAGRAM_CONFIG } from '../theme/diagram-theme.ts';
import { formatConventionProblem, pageConventionProblems } from './check-docs.ts';
import { buildLinkIndex, formatLinkProblems, rewriteLinks, type LinkProblem, type LinkTargets } from './links.ts';
import { listTrackedPaths } from './repo-paths.ts';
import { removeTitle } from './title.ts';
import { loadDocsTree, type DocSource } from './tree.ts';

/** Bump when the stored entry shape or the rendering pipeline changes, so cached entries are rendered again. */
const ENTRY_FORMAT = 16;

/** `splash` is a landing page. Its component in MarkdownContent.astro prints the H1. */
const STARLIGHT_TEMPLATES: Record<PageTemplate, 'doc' | 'splash'> = { article: 'doc', diagnostic: 'doc', diagnostics: 'doc', home: 'splash', landing: 'splash', package: 'doc', 'whats-new': 'splash' };

interface PreparedPage {
  page: DocSource;
  siteMarkdown: string;
  llmsMarkdown: string;
  template: PageTemplate;
  status: Pick<StatusLine, 'status' | 'since'> | undefined;
  kind: PackageKind | undefined;
  breadcrumb: Crumb[];
  facts: PackageFacts | undefined;
}

export function docsTreeLoader(): Loader {
  return { name: 'docs-platform-docs', load: loadDocs };
}

async function loadDocs(context: LoaderContext): Promise<void> {
  const siteDir = fileURLToPath(context.config.root);
  const settings = readSiteSettings(process.env, siteDir);
  const pages = await loadDocsTree(settings.repoRoot);
  const prepared = await preparePages(pages, settings);
  const unrendered = settings.mermaid === 'svg' ? await prerenderMermaid(context, pages, settings, siteDir) : new Set<string>();
  const withFallback = unrendered.size === 0 ? prepared : prepared.map((entry) => ({ ...entry, siteMarkdown: mermaidAsCode(entry.siteMarkdown, unrendered) }));
  await storePages(context, settings, siteDir, withFallback);
}

/** Returns the diagrams Mermaid could not render; the build warns and shows them as code. */
async function prerenderMermaid(context: LoaderContext, pages: readonly DocSource[], settings: SiteSettings, siteDir: string): Promise<Set<string>> {
  const cache = await mermaidCacheFor(settings, siteDir);
  const codes = new Set(pages.flatMap((page) => mermaidBlocks(page.markdown)));
  const failures = await prerenderDiagrams(codes, cache, playwrightRenderBatch());
  const unrendered = new Set<string>();
  for (const code of codes) {
    if ((await readDiagram(code, cache)) === undefined) unrendered.add(code);
  }
  if (unrendered.size > 0) {
    const files = pages.filter((page) => mermaidBlocks(page.markdown).some((code) => unrendered.has(code))).map((page) => `docs/${page.sourcePath}`);
    const reasons = failures.map((failure) => failure.split('\n', 3).join(' | '));
    context.logger.warn(`${unrendered.size} Mermaid diagram(s) failed to render and are shown as code:\n  ${files.join('\n  ')}\n  ${reasons.join('\n  ')}`);
  }
  return unrendered;
}

async function preparePages(pages: readonly DocSource[], settings: SiteSettings): Promise<PreparedPage[]> {
  const [ref, tracked, facts] = await Promise.all([
    resolveRepoRef(process.env, settings.repoRoot),
    listTrackedPaths(settings.repoRoot),
    readPackageFacts(settings.repoRoot, { repoUrl: settings.repoUrl, ref: settings.editBranch ?? 'HEAD' }),
  ]);
  const site: LinkTargets = {
    pageBase: '',
    repoBlobBase: `${settings.repoUrl}/blob/${ref}/`,
    repoRawBase: `${settings.repoUrl}/raw/${ref}/`,
    repoPathExists: (path) => tracked.has(path),
  };
  const llms: LinkTargets = { ...site, pageBase: settings.siteOrigin };
  const index = buildLinkIndex(pages);
  const problems: LinkProblem[] = [];
  const isPackage = (folder: string): boolean => tracked.has(`packages/${folder}/package.json`);
  const conventionProblems = packageReadmeProblems(pages, isPackage).map((problem) => formatConventionProblem(problem.sourcePath, problem));
  const readme = pages.find((page) => page.sourcePath === INDEX_SOURCE)?.markdown ?? '';
  const kinds = packageKinds(readme);
  const groups = parseIndexGroups(readme);
  const pagesById = new Map(pages.map((page) => [page.id, page]));
  const prepared = pages.map((page) => {
    const forSite = rewriteLinks(page, index, site);
    problems.push(...forSite.problems);
    const forLlms = rewriteLinks({ sourcePath: page.sourcePath, markdown: removeTitle(page.markdown) }, index, llms);
    const tree = parseMarkdown(page.markdown);
    const template = templateOf(page.sourcePath, isPackage);
    conventionProblems.push(...pageConventionProblems(page.markdown, template, tree).map((problem) => formatConventionProblem(page.sourcePath, problem)));
    return {
      page,
      siteMarkdown: forSite.markdown,
      llmsMarkdown: forLlms.markdown,
      template,
      status: readRootStatus(tree),
      kind: kinds.get(page.package),
      facts: template === 'package' ? facts.get(page.package) : undefined,
      breadcrumb: breadcrumbOf(page, pagesById, groups),
    };
  });
  const messages = [
    ...(problems.length > 0 ? [formatLinkProblems(problems)] : []),
    ...(conventionProblems.length > 0 ? [`${String(conventionProblems.length)} Markdown convention problem(s) in docs/:`, ...conventionProblems.map((line) => `  ${line}`)] : []),
  ];
  if (messages.length > 0) throw new Error(messages.join('\n'));
  return prepared;
}

async function storePages(context: LoaderContext, settings: SiteSettings, siteDir: string, prepared: readonly PreparedPage[]): Promise<void> {
  const ids = new Set<string>();
  for (const entry of prepared) {
    const { page, siteMarkdown, llmsMarkdown } = entry;
    ids.add(page.id);
    const input = entryData(entry, settings);
    const digest = context.generateDigest(JSON.stringify([ENTRY_FORMAT, settings.mermaid, DIAGRAM_CONFIG, input, siteMarkdown, llmsMarkdown]));
    if (context.store.get(page.id)?.digest === digest) continue;
    const data = await context.parseData({ id: page.id, data: input });
    const rendered = await context.renderMarkdown(siteMarkdown, { fileURL: pathToFileURL(page.absolutePath) });
    const filePath = relative(siteDir, page.absolutePath).split('\\').join('/');
    context.store.set({ id: page.id, data, body: llmsMarkdown, filePath, digest, rendered });
  }
  for (const id of context.store.keys()) {
    if (!ids.has(id)) context.store.delete(id);
  }
}

function entryData({ page, template, status, kind, facts, breadcrumb }: PreparedPage, settings: SiteSettings): Record<string, unknown> {
  return {
    ...(status === undefined ? {} : { status }),
    ...(kind === undefined ? {} : { kind }),
    ...(facts === undefined ? {} : { facts }),
    title: page.title,
    sourcePath: page.sourcePath,
    rawUrl: page.rawUrl,
    package: page.package,
    breadcrumb,
    pageTemplate: template,
    template: STARLIGHT_TEMPLATES[template],
    editUrl: settings.editBranch === undefined ? false : `${settings.repoUrl}/edit/${settings.editBranch}/docs/${page.sourcePath}`,
    // Every page it lists is in the index itself; as a hit it would come before the package a reader looks for.
    ...(template === 'home' ? { pagefind: false } : {}),
    head: [{ tag: 'link', attrs: { rel: 'alternate', type: 'text/markdown', href: page.rawUrl } }, ...(template === 'home' ? homeHead(page) : [])],
  };
}

/** Not the `description` of the entry: starlight-llms-txt would print that above the same sentence of the page. */
function homeHead({ title, markdown }: DocSource): Record<string, unknown>[] {
  const content = parseIndexPage(markdown).lead.map(({ text }) => text).join('');
  const names = content === '' ? [] : [{ name: 'description' }, { property: 'og:description' }];
  return [{ tag: 'title', content: title }, ...names.map((name) => ({ tag: 'meta', attrs: { ...name, content } }))];
}

export function rawDocsLoader(): Loader {
  return {
    name: 'docs-platform-raw',
    load: async (context) => {
      const settings = readSiteSettings(process.env, fileURLToPath(context.config.root));
      const pages = await loadDocsTree(settings.repoRoot);
      context.store.clear();
      for (const page of pages) {
        context.store.set({ id: page.sourcePath, data: {}, body: page.markdown, digest: context.generateDigest(page.markdown) });
      }
    },
  };
}
