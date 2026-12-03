import { relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Loader, LoaderContext } from 'astro/loaders';
import { readSiteSettings, resolveRepoRef, type SiteSettings } from '../env.ts';
import { buildLinkIndex, formatLinkProblems, rewriteLinks, type LinkProblem, type LinkTargets } from './links.ts';
import { listTrackedPaths } from './repo-paths.ts';
import { removeTitle } from './title.ts';
import { loadDocsTree, type DocSource } from './tree.ts';

/** Bump when the stored entry shape or the rendering pipeline changes, so cached entries are rendered again. */
const ENTRY_FORMAT = 1;

interface PreparedPage {
  page: DocSource;
  siteMarkdown: string;
  llmsMarkdown: string;
}

export function docsTreeLoader(): Loader {
  return { name: 'docs-platform-docs', load: loadDocs };
}

async function loadDocs(context: LoaderContext): Promise<void> {
  const siteDir = fileURLToPath(context.config.root);
  const settings = readSiteSettings(process.env, siteDir);
  const pages = await loadDocsTree(settings.repoRoot);
  await storePages(context, settings, siteDir, await preparePages(pages, settings));
}

async function preparePages(pages: readonly DocSource[], settings: SiteSettings): Promise<PreparedPage[]> {
  const [ref, tracked] = await Promise.all([resolveRepoRef(process.env, settings.repoRoot), listTrackedPaths(settings.repoRoot)]);
  const site: LinkTargets = {
    pageBase: '',
    repoBlobBase: `${settings.repoUrl}/blob/${ref}/`,
    repoRawBase: `${settings.repoUrl}/raw/${ref}/`,
    repoPathExists: (path) => tracked.has(path),
  };
  const llms: LinkTargets = { ...site, pageBase: settings.siteOrigin };
  const index = buildLinkIndex(pages);
  const problems: LinkProblem[] = [];
  const prepared = pages.map((page) => {
    const forSite = rewriteLinks(page, index, site);
    problems.push(...forSite.problems);
    const forLlms = rewriteLinks({ sourcePath: page.sourcePath, markdown: removeTitle(page.markdown) }, index, llms);
    return { page, siteMarkdown: forSite.markdown, llmsMarkdown: forLlms.markdown };
  });
  if (problems.length > 0) throw new Error(formatLinkProblems(problems));
  return prepared;
}

async function storePages(context: LoaderContext, settings: SiteSettings, siteDir: string, prepared: readonly PreparedPage[]): Promise<void> {
  const ids = new Set<string>();
  for (const { page, siteMarkdown, llmsMarkdown } of prepared) {
    ids.add(page.id);
    const input = entryData(page, settings);
    const digest = context.generateDigest(JSON.stringify([ENTRY_FORMAT, input, siteMarkdown, llmsMarkdown]));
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

function entryData(page: DocSource, settings: SiteSettings): Record<string, unknown> {
  return {
    title: page.title,
    sourcePath: page.sourcePath,
    rawUrl: page.rawUrl,
    package: page.package,
    editUrl: settings.editBranch === undefined ? false : `${settings.repoUrl}/edit/${settings.editBranch}/docs/${page.sourcePath}`,
    head: [{ tag: 'link', attrs: { rel: 'alternate', type: 'text/markdown', href: page.rawUrl } }],
  };
}
