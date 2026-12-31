import { routeOf } from './content-rules.ts';
import { INDEX_SOURCE } from './index-groups.ts';
import { WHATS_NEW } from './release-line.ts';

/** `article` is every page without a shape of its own. */
export const PAGE_TEMPLATES = ['article', 'diagnostic', 'diagnostics', 'home', 'landing', 'package', 'whats-new'] as const;

/** The index of the codes that the build and the doctor print, relative to `docs/`. */
export const DIAGNOSTICS_INDEX = 'compiler/diagnostics/README.md';

/** The page of one code. */
const DIAGNOSTIC = /^compiler\/diagnostics\/[^/]+$/;

/** Pages of cards that open a header tab. */
const LANDING_PAGES: readonly string[] = ['examples/README.md', 'tooling.md'];

export type PageTemplate = (typeof PAGE_TEMPLATES)[number];

/** `isPackage` tells `docs/http/README.md` from `docs/examples/README.md`. */
export function templateOf(sourcePath: string, isPackage: (folder: string) => boolean): PageTemplate {
  if (sourcePath === INDEX_SOURCE) return 'home';
  if (WHATS_NEW.test(sourcePath)) return 'whats-new';
  if (sourcePath === DIAGNOSTICS_INDEX) return 'diagnostics';
  if (DIAGNOSTIC.test(sourcePath)) return 'diagnostic';
  if (LANDING_PAGES.includes(sourcePath)) return 'landing';
  const folder = routeOf(sourcePath).package;
  return sourcePath === `${folder}/README.md` && isPackage(folder) ? 'package' : 'article';
}
