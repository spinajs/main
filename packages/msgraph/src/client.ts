import { InvalidArgument, UnexpectedServerError } from '@spinajs/exceptions';

import { errorCode } from './error-code.js';
import type { GraphErrorBody } from './error-code.js';
import { GraphError, GraphForbidden, GraphNotFound, GraphThrottled, GraphTooLarge } from './errors.js';
import { GraphFiles } from './features/files.js';
import { GraphLists } from './features/lists.js';
import { GraphShares } from './features/shares.js';
import { GraphCalendar } from './features/calendar.js';
import { GraphMail } from './features/mail.js';
import { GraphTeams } from './features/teams.js';
import type { GraphTokenSource } from './token-source.js';
import type { GraphHttpResponse, GraphMethod, GraphTransport } from './transport.js';
import { hasCredentials, trimSlashes } from './url.js';

export interface GraphRequest {
  readonly method: GraphMethod;
  /** Relative to the base ('/me/drive'), or absolute: a next link or an upload / monitor URL. */
  readonly path: string;
  readonly scopes: readonly string[];
  readonly query?: Readonly<Record<string, string>>;
  readonly json?: unknown;
  readonly body?: Uint8Array;
  readonly contentType?: string;
  readonly headers?: Readonly<Record<string, string>>;
  /** False: no Authorization header (upload session PUTs, copy monitors); default true. */
  readonly auth?: boolean;
  /** True: not sent again after 503 or 504, for a PUT or DELETE that must not happen twice; 429 is still retried. */
  readonly once?: boolean;
}

export interface GraphClientOptions {
  readonly transport: GraphTransport;
  readonly tokens: GraphTokenSource;
  readonly baseUrl?: string;
  readonly maxAttempts?: number;
  readonly maxWaitMs?: number;
  readonly maxBytes?: number;
  readonly timeoutMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface GraphPage<T> {
  readonly items: readonly T[];
  readonly next: string | null;
}

const UNAVAILABLE = new Set([503, 504]);
// POST and PATCH are left out: Graph may have done the work before it answered 503 or 504.
const REPEATABLE: ReadonlySet<GraphMethod> = new Set<GraphMethod>(['GET', 'PUT', 'DELETE']);
/** The form HTTP sends (IMF-fixdate); Date.parse alone also reads '1.5' and '-1' as dates. */
const HTTP_DATE = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/;
const decoder = new TextDecoder();

export class GraphClient {
  public readonly sleep: (ms: number) => Promise<void>;
  public readonly maxBytes: number;
  protected readonly base: URL;
  protected filesFeature?: GraphFiles;
  protected sharesFeature?: GraphShares;
  protected listsFeature?: GraphLists;
  protected mailFeature?: GraphMail;
  protected calendarFeature?: GraphCalendar;
  protected teamsFeature?: GraphTeams;

  constructor(protected readonly o: GraphClientOptions) {
    this.base = new URL(`${trimSlashes(o.baseUrl ?? 'https://graph.microsoft.com/v1.0')}/`);
    this.sleep = o.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.maxBytes = o.maxBytes ?? 26_214_400;
  }

  public get files(): GraphFiles {
    return (this.filesFeature ??= new GraphFiles(this));
  }

  public get shares(): GraphShares {
    return (this.sharesFeature ??= new GraphShares(this));
  }

  public get lists(): GraphLists {
    return (this.listsFeature ??= new GraphLists(this));
  }

  public get mail(): GraphMail {
    return (this.mailFeature ??= new GraphMail(this));
  }

  public get calendar(): GraphCalendar {
    return (this.calendarFeature ??= new GraphCalendar(this));
  }

  public get teams(): GraphTeams {
    return (this.teamsFeature ??= new GraphTeams(this));
  }

  public async json<T>(r: GraphRequest): Promise<T> {
    const res = await this.send(r);
    if (res.body.length === 0) return undefined as T;
    try {
      return JSON.parse(decoder.decode(res.body)) as T;
    } catch {
      // A SyntaxError of JSON.parse quotes the body.
      throw new UnexpectedServerError('msgraph: Microsoft Graph answered a body that is not JSON');
    }
  }

  public async send(r: GraphRequest): Promise<GraphHttpResponse> {
    const url = this.urlOf(r);
    const { headers, body } = this.payloadOf(r);
    let attempt = 1;
    let fresh = false;
    let mayBeDeleted = false;
    for (;;) {
      const sent = r.auth !== false ? { ...headers, authorization: `Bearer ${await this.o.tokens.token(r.scopes)}` } : headers;
      const res = await this.o.transport.send({ method: r.method, url, headers: sent, maxBytes: this.maxBytes, timeoutMs: this.o.timeoutMs ?? 60_000, ...(body !== undefined ? { body } : {}) });
      if (res.status < 400) return res;
      if (res.status === 401 && r.auth !== false) {
        // Graph refuses the token itself (consent or sessions revoked, continuous access evaluation) and has not
        // processed the request, so one more try with a fresh token is safe for every method.
        if (fresh) throw this.o.tokens.refusal(r.scopes);
        fresh = true;
        await this.o.tokens.forget();
        continue;
      }
      if (res.status === 404 && mayBeDeleted) return { status: 204, headers: {}, body: new Uint8Array() };
      await this.waitToRetry(r, res, attempt);
      // Graph may have deleted the item before it answered 503 or 504: a 404 from here on says it is gone.
      mayBeDeleted ||= r.method === 'DELETE' && UNAVAILABLE.has(res.status);
      attempt++;
    }
  }

  /** Throws the error of `res` unless it may be sent again; else waits as long as Graph asks. */
  protected async waitToRetry(r: GraphRequest, res: GraphHttpResponse, attempt: number): Promise<void> {
    const repeatable = REPEATABLE.has(r.method) && r.once !== true;
    if (res.status !== 429 && !(UNAVAILABLE.has(res.status) && repeatable)) throw errorOf(res);
    const wait = retryAfterMs(res.headers['retry-after']) ?? 1000 * 2 ** (attempt - 1);
    if (attempt >= (this.o.maxAttempts ?? 3) || wait > (this.o.maxWaitMs ?? 60_000)) throw new GraphThrottled(Math.ceil(wait / 1000));
    await this.sleep(wait);
  }

  protected payloadOf(r: GraphRequest): { headers: Record<string, string>; body: Uint8Array | string | undefined } {
    const headers: Record<string, string> = { accept: 'application/json', ...r.headers };
    if (r.json !== undefined) headers['content-type'] = 'application/json';
    else if (r.contentType) headers['content-type'] = r.contentType;
    const body = r.json !== undefined ? JSON.stringify(r.json) : r.body;
    if (body !== undefined && (typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength) > this.maxBytes) throw new GraphTooLarge(this.maxBytes);
    return { headers, body };
  }

  /**
   * An `@odata.nextLink` as the next request's path. It must page `collection`, the path the caller lists itself:
   * on the HTTP routes a next link is caller input, and the token would read any other collection as well.
   */
  public nextLink(url: string, collection: string): string {
    let next: URL;
    try {
      next = new URL(url);
    } catch {
      throw new InvalidArgument('msgraph: next is not a URL');
    }
    const own = new URL(collection.startsWith('/') ? collection.slice(1) : collection, this.base);
    // URL parsing has already resolved dot segments, so the comparison cannot be walked around.
    if (hasCredentials(next) || next.origin !== own.origin || !samePath(next.pathname, own.pathname)) throw new InvalidArgument('msgraph: next is not a page of this collection');
    return next.toString();
  }

  protected urlOf(r: GraphRequest): string {
    const url = r.path.startsWith('/') ? new URL(r.path.slice(1), this.base) : new URL(r.path, this.base);
    if (hasCredentials(url)) throw new InvalidArgument('msgraph: a request URL must not carry credentials');
    // Checked on the parsed URL, not on how the path is written: 'http://', 'HTTPS://' or '../beta' would pass a
    // prefix test. Upload and monitor URLs (auth false) are pre-authenticated.
    if (r.auth !== false && (url.origin !== this.base.origin || !url.pathname.startsWith(this.base.pathname))) throw new InvalidArgument('msgraph: an authenticated request must go to Microsoft Graph');
    for (const [k, v] of Object.entries(r.query ?? {})) url.searchParams.set(k, v);
    return url.toString();
  }
}

/** Segment by segment after percent-decoding: Graph may answer `%21` where the request had `!`. */
function samePath(a: string, b: string): boolean {
  const left = segments(a);
  const right = segments(b);
  return left !== null && right !== null && left.length === right.length && left.every((s, i) => s === right.at(i));
}

function segments(pathname: string): string[] | null {
  try {
    return pathname.split('/').map((s) => decodeURIComponent(s));
  } catch {
    return null;
  }
}

function retryAfterMs(value: string | undefined): number | null {
  if (value === undefined) return null;
  if (/^\d{1,9}$/.test(value)) return Number(value) * 1000;
  const at = HTTP_DATE.test(value) ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null;
}

function errorOf(res: GraphHttpResponse): Error {
  let code = 'unknown';
  try {
    code = errorCode(JSON.parse(decoder.decode(res.body)) as GraphErrorBody | null) ?? code;
  } catch {
    // A body that is not JSON keeps the code 'unknown'.
  }
  if (res.status === 404) return new GraphNotFound();
  if (res.status === 403) return new GraphForbidden(code);
  return new GraphError(res.status, code);
}
