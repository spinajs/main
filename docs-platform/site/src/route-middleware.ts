import { defineRouteMiddleware } from '@astrojs/starlight/route-data';
import { pruneSidebar } from './navigation/prune.ts';

export const onRequest = defineRouteMiddleware((context) => {
  const route = context.locals.starlightRoute;
  route.sidebar = pruneSidebar(route.sidebar);
});
