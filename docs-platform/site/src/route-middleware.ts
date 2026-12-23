import { defineRouteMiddleware } from '@astrojs/starlight/route-data';
import { readDocMeta } from './content/doc-meta.ts';
import { refSections } from './content/package-page.ts';
import { currentSidebar } from './navigation/current-sidebar.ts';
import { toStarlight } from './navigation/sidebar.ts';

export const onRequest = defineRouteMiddleware((context) => {
  const route = context.locals.starlightRoute;
  const meta = readDocMeta(route.entry.data);
  const sidebar = currentSidebar(route.entry.data);
  if (meta && sidebar) {
    Object.assign(route, toStarlight(sidebar.groups, meta.sourcePath));
    // A tab with one page, such as "What's new", has nothing to list.
    if (sidebar.package === undefined && sidebar.groups.flatMap(({ pages }) => pages).length === 1) route.hasSidebar = false;
  }
  // PackagePage.astro prints these headings, so Starlight does not find them in the Markdown.
  if (meta?.facts) route.toc?.items.push(...refSections(meta.facts).map(({ id, label }) => ({ depth: 2, slug: id, text: label, children: [] })));
});
