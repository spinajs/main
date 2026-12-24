import { defineRouteMiddleware } from '@astrojs/starlight/route-data';
import { readDocMeta } from './content/doc-meta.ts';
import { refSections } from './content/package-page.ts';
import { pruneSidebar } from './navigation/prune.ts';

export const onRequest = defineRouteMiddleware((context) => {
  const route = context.locals.starlightRoute;
  route.sidebar = pruneSidebar(route.sidebar);
  const facts = readDocMeta(route.entry.data)?.facts;
  // PackagePage.astro prints these headings, so Starlight does not find them in the Markdown.
  if (facts) route.toc?.items.push(...refSections(facts).map(({ id, label }) => ({ depth: 2, slug: id, text: label, children: [] })));
});
