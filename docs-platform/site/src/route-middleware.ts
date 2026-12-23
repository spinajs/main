import { defineRouteMiddleware } from '@astrojs/starlight/route-data';
import { pruneSidebar } from './navigation/prune.ts';

export const onRequest = defineRouteMiddleware((context) => {
  const route = context.locals.starlightRoute;
  route.sidebar = pruneSidebar(route.sidebar);
  // Starlight drops the menu of phones together with the sidebar. MarkdownContent.astro hides the sidebar on wide windows.
  route.hasSidebar = true;
});
