import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rehypeHeadingIds, unified, type RemarkPlugins } from '@astrojs/markdown-remark';
import starlight from '@astrojs/starlight';
import { HOME_ID } from '@docs-platform/model/content-rules';
import { parseIndexGroups } from '@docs-platform/model/index-groups';
import { defineConfig } from 'astro/config';
import starlightLlmsTxt from 'starlight-llms-txt';
import { loadDocsTree } from './src/content/tree.ts';
import { readSiteSettings } from './src/env.ts';
import { LLMS_DETAILS, LLMS_SMALL_EXCLUDE, packageSets } from './src/llms/options.ts';
import { rehypeDropTitle } from './src/markdown/drop-title.ts';
import { mermaidCacheFor } from './src/markdown/mermaid.ts';
import { rehypeChecklists } from './src/markdown/rehype-checklists.ts';
import { rehypeStatusBadges } from './src/markdown/rehype-status-badges.ts';
import { rehypeTables } from './src/markdown/rehype-tables.ts';
import { rehypeTaskLists } from './src/markdown/rehype-task-lists.ts';
import { remarkAlerts } from './src/markdown/remark-alerts.ts';
import { remarkCodeTabs } from './src/markdown/remark-code-tabs.ts';
import { remarkDiagnosticCodes } from './src/markdown/remark-diagnostic-codes.ts';
import { remarkFeatureCards } from './src/markdown/remark-feature-cards.ts';
import { remarkFileTree } from './src/markdown/remark-file-tree.ts';
import { remarkMermaid } from './src/markdown/remark-mermaid.ts';
import { remarkPackageSections } from './src/markdown/remark-package-sections.ts';
import { remarkStatus } from './src/markdown/remark-status.ts';
import { remarkSteps } from './src/markdown/remark-steps.ts';
import { remarkSystemMap } from './src/markdown/remark-system-map.ts';
import { codeBlocks } from './src/theme/code-theme.ts';
import { SITE_TITLE, themeComponents, themeCss, themeFonts, themeLogo } from './src/theme/index.ts';

const siteDir = fileURLToPath(new URL('.', import.meta.url));
const settings = readSiteSettings(process.env, siteDir);
// Starlight's own Markdown transforms (heading anchors, asides) run only for docsLoader content and these folders.
const processedDocsDir = `${relative(siteDir, settings.docsDir).split('\\').join('/')}/`;
const pages = await loadDocsTree(settings.repoRoot);
const indexGroups = parseIndexGroups(pages.find((page) => page.id === HOME_ID)?.markdown ?? '');
const sources = new Map(pages.map((page) => [page.url, page.sourcePath]));
const remarkPlugins: RemarkPlugins = [remarkAlerts, remarkStatus, remarkSteps, remarkCodeTabs, remarkFileTree, remarkFeatureCards, remarkPackageSections, remarkSystemMap, remarkDiagnosticCodes];
if (settings.mermaid === 'svg') remarkPlugins.push([remarkMermaid, { cache: await mermaidCacheFor(settings, siteDir) }]);

export default defineConfig({
  site: settings.siteOrigin,
  trailingSlash: 'always',
  build: { format: 'directory' },
  ...(settings.outDir === undefined ? {} : { outDir: settings.outDir }),
  ...(settings.astroCacheDir === undefined ? {} : { cacheDir: settings.astroCacheDir }),
  markdown: {
    // GitHub renders the same files without smart punctuation; "a--b" must keep the anchor GitHub gives it.
    processor: unified({ smartypants: false, remarkPlugins, rehypePlugins: [rehypeHeadingIds, rehypeDropTitle, rehypeStatusBadges, rehypeTables, rehypeTaskLists, [rehypeChecklists, { sources }]] }),
  },
  fonts: themeFonts,
  integrations: [
    starlight({
      title: SITE_TITLE,
      logo: themeLogo,
      customCss: themeCss,
      components: themeComponents,
      expressiveCode: codeBlocks,
      // Each tab and package has its own, see src/route-middleware.ts. Without this line Starlight makes one of all pages.
      sidebar: [],
      // src/pages/404.astro replaces it.
      disable404Route: true,
      routeMiddleware: './src/route-middleware.ts',
      markdown: { processedDirs: [processedDocsDir] },
      plugins: [
        starlightLlmsTxt({
          projectName: SITE_TITLE,
          description: 'Documentation of the SpinaJS framework packages, one section per package.',
          details: LLMS_DETAILS,
          // entry.body holds the page Markdown with absolute links (see loader); faster and closer to the source than HTML conversion.
          rawContent: true,
          customSets: packageSets(pages, indexGroups),
          exclude: LLMS_SMALL_EXCLUDE,
          promote: [HOME_ID],
        }),
      ],
    }),
  ],
});
