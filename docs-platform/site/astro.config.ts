import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rehypeHeadingIds, unified } from '@astrojs/markdown-remark';
import starlight from '@astrojs/starlight';
import { defineConfig } from 'astro/config';
import { readSiteSettings } from './src/env.ts';
import { rehypeDropTitle } from './src/markdown/drop-title.ts';

const siteDir = fileURLToPath(new URL('.', import.meta.url));
const settings = readSiteSettings(process.env, siteDir);
// Starlight's own Markdown transforms (heading anchors, asides) run only for docsLoader content and these folders.
const processedDocsDir = `${relative(siteDir, settings.docsDir).split('\\').join('/')}/`;

export default defineConfig({
  site: settings.siteOrigin,
  trailingSlash: 'always',
  build: { format: 'directory' },
  ...(settings.outDir === undefined ? {} : { outDir: settings.outDir }),
  ...(settings.astroCacheDir === undefined ? {} : { cacheDir: settings.astroCacheDir }),
  markdown: {
    // GitHub renders the same files without smart punctuation; "a--b" must keep the anchor GitHub gives it.
    processor: unified({ smartypants: false, rehypePlugins: [rehypeHeadingIds, rehypeDropTitle] }),
  },
  integrations: [
    starlight({
      title: 'SpinaJS',
      social: [{ icon: 'github', label: 'GitHub', href: settings.repoUrl }],
      markdown: { processedDirs: [processedDocsDir] },
    }),
  ],
});
