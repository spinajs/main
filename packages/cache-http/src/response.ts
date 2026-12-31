import { ReplayedResponse } from '@spinajs/http';
import type { CapturedJsonReply, IRouteOutcome } from '@spinajs/http';
import { isPlainObject } from '@spinajs/util';
import type { ResponseCacheScope } from './options.js';
import { cacheDirectives, namesIn } from './route-support.js';

// a reply whose route varies it on these was made for one caller
const PER_CALLER_VARY: ReadonlySet<string> = new Set(['cookie', 'authorization']);

// what a stored reply keeps, on every scope: another route header may belong to one request (X-Request-Id) or one
// session (a CSRF token), and one principal has many sessions
const KEPT_HEADERS: ReadonlySet<string> = new Set(['content-type', 'content-language', 'content-disposition', 'etag', 'last-modified', 'location', 'link', 'cache-control', 'expires', 'vary']);

const JSON_TYPE = /^application\/(?:[\w.+-]+\+)?json\s*(?:;|$)/i;

// what node's setHeader refuses in a value
const INVALID_VALUE = /[^\t\x20-\x7e\x80-\xff]/;

/** The response headers `CachedResponse.toStore` reads; an express response is one. */
export interface StoredResponseHeaders {
  getHeader(name: string): number | string | readonly string[] | undefined;
}

/**
 * A stored reply sent again. A ReplayedResponse, so a hook that changes data and already shaped the stored body skips
 * it as it skips an idempotent replay; unlike one, it says nothing about a replay in its headers.
 */
export class CachedResponse extends ReplayedResponse {
  // from() is the only way in: a value of a store is sent only after its check
  private constructor(reply: CapturedJsonReply) {
    super(reply);
  }

  /**
   * The response of a value read from a store; undefined for one that may not be sent, which another version or
   * application may have written: anything but status 200, a JSON content type, headers a response can carry and a body
   * that parses.
   */
  public static from(value: unknown): CachedResponse | undefined {
    const reply = CachedResponse.checked(value);
    return reply === undefined ? undefined : new CachedResponse(reply);
  }

  /**
   * What the response cache stores of a finished route: the JSON reply when the route answered no error, the response set
   * no cookie, did not vary on `*` (nor, on a tenant or shared route with a `Vary` of its own, on `Cookie` or
   * `Authorization`, whoever added them) and said neither `no-store`, `no-cache` nor, on a tenant or shared route,
   * `private`; undefined when nothing is stored. The stored reply keeps only the headers that describe its body.
   */
  public static toStore(outcome: IRouteOutcome, res: StoredResponseHeaders, scope: ResponseCacheScope): CapturedJsonReply | undefined {
    if (outcome.error !== undefined || res.getHeader('set-cookie') !== undefined || namesIn(res.getHeader('vary')).includes('*')) return undefined;
    const directives = cacheDirectives(res);
    // no-cache: a stored reply may not be used without asking the origin, and a hit never asks
    if (directives.includes('no-store') || directives.includes('no-cache') || (directives.includes('private') && scope !== 'principal')) return undefined;
    const reply = CachedResponse.checked(outcome.reply);
    // only when the route set a Vary, which then holds the middlewares' fields too: alone, theirs (intl-http's Cookie, CORS's Origin) name what they key or set again on a hit
    if (scope !== 'principal' && namesIn(reply?.headers.vary).some((name) => PER_CALLER_VARY.has(name))) return undefined;
    return reply;
  }

  private static checked(value: unknown): CapturedJsonReply | undefined {
    if (!isPlainObject(value) || value.status !== 200) return undefined;
    const headers = CachedResponse.headersOf(value.headers);
    const body = value.body;
    return headers !== undefined && CachedResponse.isJsonBody(body) ? { status: 200, headers, body } : undefined;
  }

  private static headersOf(value: unknown): Record<string, string> | undefined {
    if (!isPlainObject(value)) return undefined;
    const kept: [string, string][] = [];
    for (const [given, text] of Object.entries(value)) {
      const name = given.toLowerCase();
      if (!KEPT_HEADERS.has(name)) continue;
      if (typeof text !== 'string' || INVALID_VALUE.test(text)) return undefined;
      kept.push([name, text]);
    }
    const headers = Object.fromEntries(kept);
    return JSON_TYPE.test(headers['content-type'] ?? '') ? headers : undefined;
  }

  private static isJsonBody(body: unknown): body is string | null {
    if (body === null) return true;
    if (typeof body !== 'string') return false;
    try {
      JSON.parse(body);
      return true;
    } catch {
      return false;
    }
  }

  protected override mark(): void {
    // a hit is not a replay of the request
  }
}
