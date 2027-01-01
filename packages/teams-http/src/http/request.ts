import { pageIndexLinks } from '@spinajs/http';
import type { Page } from '@spinajs/teams';

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 200;

/** `@Query` validated `page` and `size` against `PAGE_QUERY` and `SIZE_QUERY`; absent ones take the defaults. */
export function pageOf(page?: number, size?: number): Page {
  const limit = size ?? DEFAULT_PAGE_SIZE;
  return Object.freeze({ limit, offset: (page ?? 0) * limit });
}

/** `Link` targets in the `page` (from 0) and `size` parameters. */
export const TEAMS_PAGE_LINKS = pageIndexLinks('page', 'size', 0);

/** A copy without the undefined keys, so a service reading `'key' in input` sees only what the client sent. */
export function definedOnly<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}
