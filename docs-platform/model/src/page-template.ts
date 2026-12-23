import { routeOf } from './content-rules.ts';
import { INDEX_SOURCE } from './index-groups.ts';
import { WHATS_NEW } from './release-line.ts';

/** `article` is every page without a shape of its own. */
export const PAGE_TEMPLATES = ['article', 'home', 'package', 'whats-new'] as const;

export type PageTemplate = (typeof PAGE_TEMPLATES)[number];

/** `isPackage` tells `docs/http/README.md` from `docs/examples/README.md`. */
export function templateOf(sourcePath: string, isPackage: (folder: string) => boolean): PageTemplate {
  if (sourcePath === INDEX_SOURCE) return 'home';
  if (WHATS_NEW.test(sourcePath)) return 'whats-new';
  const folder = routeOf(sourcePath).package;
  return sourcePath === `${folder}/README.md` && isPackage(folder) ? 'package' : 'article';
}
