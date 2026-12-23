import { defineRouteMiddleware } from '@astrojs/starlight/route-data';
import { pruneSidebar } from './navigation/prune.ts';

export const onRequest = defineRouteMiddleware((context) => {
  const route = context.locals.starlightRoute;
  route.sidebar = pruneSidebar(route.sidebar);
  // Starlight puts a link "Overview" to the page title first.
  if (route.toc !== undefined) route.toc = { ...route.toc, items: route.toc.items.slice(1) };
});
