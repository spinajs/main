import type * as express from 'express';
import type { IResponseOptions, Response, ResponseFunction } from '../interfaces.js';
import { sensitiveKeyMatcher } from '../util/redact.js';
import { Ok } from './ok.js';

/** Turns a target page into the query parameters that address it on the route. */
export interface IPageLinks {
  query(offset: number, limit: number): Record<string, string>;
}

export interface IPageInfo {
  /** Rows the list matches before paging. */
  total: number;
  offset: number;
  limit: number;
  /** Without it the reply has no `Link` header. */
  links?: IPageLinks;
}

export interface ICursorInfo {
  /** Cursor of the next page; null on the last one. */
  next: string | null;
  /** Query parameter the cursor travels in. Default `after`; `CursorQuery` calls it `cursor`. */
  param?: string;
  /** Rows the list matches, when the list can count them. */
  total?: number;
}

/** `?offset=&limit=`. */
export function offsetLinks(offset = 'offset', limit = 'limit'): IPageLinks {
  return { query: (at, size) => ({ [offset]: String(at), [limit]: String(size) }) };
}

/** `?page=&pageSize=`, the page counted from `firstPage`. */
export function pageIndexLinks(page = 'page', size = 'pageSize', firstPage = 1): IPageLinks {
  return { query: (at, count) => ({ [page]: String(Math.floor(at / count) + firstPage), [size]: String(count) }) };
}

/** One JSON query value `{ "limit", "page" }` with the page counted from 0, as orm-http's `PaginationDTO` reads it. */
export function jsonPageLinks(param = 'pagination'): IPageLinks {
  return { query: (at, count) => ({ [param]: JSON.stringify({ limit: count, page: Math.floor(at / count) }) }) };
}

// `items <first>-<last>/<total>`, or `items */<total>` for a page that holds no row.
export function contentRange(offset: number, count: number, total: number): string {
  return count > 0 ? `items ${offset}-${offset + count - 1}/${total}` : `items */${total}`;
}

// A Link header lands in proxy and CDN logs, so query keys that carry credentials stay out of it.
const isSecretKey = sensitiveKeyMatcher(['token', 'secret', 'password', 'signature', 'apikey', 'api_key']);

/** The request's own path and query, without credential keys, with `params` set over the query. */
export function requestLink(originalUrl: string, params: Record<string, string>): string {
  const url = new URL(originalUrl, 'http://link.invalid');
  for (const key of [...url.searchParams.keys()].filter(isSecretKey)) url.searchParams.delete(key);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  // An absolute-path reference keeps the Host header out of the link; one leading slash keeps it from reading as `//host/`.
  return `/${url.pathname.replace(/^\/+/, '')}?${url.searchParams}`;
}

// The links repeat the query up to four times; nginx answers 502 when all headers pass its default 4 KB buffer.
const MAX_PAGE_LINKS_LENGTH = 2048;

/** The `Link` value of an offset page: first, prev, next and last, or `next` alone when they are too long together. */
function pageLinks(req: express.Request, page: IPageInfo): string | undefined {
  const { links, offset, limit, total } = page;
  if (!links || limit < 1) return undefined;

  const last = total > 0 ? Math.floor((total - 1) / limit) * limit : 0;
  const targets: [string, number][] = [['first', 0]];
  if (offset > 0) targets.push(['prev', Math.max(0, Math.min(offset - limit, last))]);
  if (offset + limit < total) targets.push(['next', offset + limit]);
  targets.push(['last', last]);

  const link = ([rel, at]: [string, number]) => `<${requestLink(req.originalUrl, links.query(at, limit))}>; rel="${rel}"`;
  const all = targets.map(link).join(', ');
  if (all.length <= MAX_PAGE_LINKS_LENGTH) return all;
  const next = targets.find(([rel]) => rel === 'next');
  return next && link(next);
}

// An own header, so a stored or replayed reply keeps it; joined, as @Deprecated has put its Link on `res`.
function addLink(reply: Response, res: express.Response, value: string): void {
  reply.setHeader('Link', [res.getHeader('Link') ?? [], value].flat().join(', '));
}

/** 200 with the rows as a plain array; the paging data goes in `X-Total-Count`, `Content-Range` and `Link`. */
export class PagedOk<T extends readonly unknown[] = unknown[]> extends Ok<T> {
  constructor(
    rows: T | Promise<T>,
    protected page: IPageInfo,
    options?: IResponseOptions,
  ) {
    super(rows, options);
    this.setHeader('X-Total-Count', page.total);
    this.setHeader('Vary', 'Accept');
  }

  public async execute(req: express.Request, res: express.Response): Promise<ResponseFunction | void> {
    const rows = await this.data;
    this.setHeader('Content-Range', contentRange(this.page.offset, rows?.length ?? 0, this.page.total));
    const links = pageLinks(req, this.page);
    if (links) addLink(this, res, links);
    return super.execute(req, res);
  }
}

/** 200 with the rows as a plain array; the next page is `Link: <…>; rel="next"`, the total `X-Total-Count` when known. */
export class CursorOk<T extends readonly unknown[] = unknown[]> extends Ok<T> {
  constructor(
    rows: T | Promise<T>,
    protected cursor: ICursorInfo,
    options?: IResponseOptions,
  ) {
    super(rows, options);
    if (cursor.total !== undefined) this.setHeader('X-Total-Count', cursor.total);
    this.setHeader('Vary', 'Accept');
  }

  public async execute(req: express.Request, res: express.Response): Promise<ResponseFunction | void> {
    const { next, param = 'after' } = this.cursor;
    if (next !== null) addLink(this, res, `<${requestLink(req.originalUrl, { [param]: next })}>; rel="next"`);
    return super.execute(req, res);
  }
}
