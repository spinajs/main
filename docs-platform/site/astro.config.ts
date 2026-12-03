import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rehypeHeadingIds, unified, type RemarkPlugins } from '@astrojs/markdown-remark';
import starlight from '@astrojs/starlight';
import { defineConfig } from 'astro/config';
import { loadDocsTree } from './src/content/tree.ts';
import { readSiteSettings } from './src/env.ts';
import { rehypeDropTitle } from './src/markdown/drop-title.ts';
import { mermaidCacheFor } from './src/markdown/mermaid.ts';
import { remarkMermaid } from './src/markdown/remark-mermaid.ts';
import { parseIndexGroups } from './src/navigation/index-groups.ts';
import { buildSidebar } from './src/navigation/sidebar.ts';

const siteDir = fileURLToPath(new URL('.', import.meta.url));
const settings = readSiteSettings(process.env, siteDir);
// Starlight's own Markdown transforms (heading anchors, asides) run only for docsLoader content and these folders.
const processedDocsDir = `${relative(siteDir, settings.docsDir).split('\\').join('/')}/`;
const pages = await loadDocsTree(settings.repoRoot);
const indexGroups = parseIndexGroups(pages.find((page) => page.id === 'index')?.markdown ?? '');
const remarkPlugins: RemarkPlugins = settings.mermaid === 'svg' ? [[remarkMermaid, { cache: await mermaidCacheFor(settings, siteDir) }]] : [];

export default defineConfig({
  site: settings.siteOrigin,
  trailingSlash: 'always',
  build: { format: 'directory' },
  ...(settings.outDir === undefined ? {} : { outDir: settings.outDir }),
  ...(settings.astroCacheDir === undefined ? {} : { cacheDir: settings.astroCacheDir }),
  markdown: {
    // GitHub renders the same files without smart punctuation; "a--b" must keep the anchor GitHub gives it.
    processor: unified({ smartypants: false, remarkPlugins, rehypePlugins: [rehypeHeadingIds, rehypeDropTitle] }),
  },
  integrations: [
    starlight({
      title: 'SpinaJS',
      social: [{ icon: 'github', label: 'GitHub', href: settings.repoUrl }],
      customCss: ['./src/styles/mermaid.css'],
      sidebar: buildSidebar(pages, indexGroups),
      routeMiddleware: './src/route-middleware.ts',
      markdown: { processedDirs: [processedDocsDir] },
    }),
  ],
});
