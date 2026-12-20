import { Injectable } from '@spinajs/di';

import { GraphError, GraphTooLarge } from './errors.js';

export type GraphMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface GraphHttpRequest {
  readonly method: GraphMethod;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: Uint8Array | string;
  /** An answer body over this size is refused (GraphTooLarge); default 26 214 400. */
  readonly maxBytes?: number;
  /** For the whole exchange, the body included; default 60 000. */
  readonly timeoutMs?: number;
  /** 'manual' answers a redirect itself instead of following it; default 'follow'. */
  readonly redirect?: 'follow' | 'manual';
}

export interface GraphHttpResponse {
  readonly status: number;
  /** Lower-case names. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

/** The HTTP port of the Graph client; tests replace it with FakeGraphTransport. */
export abstract class GraphTransport {
  /**
   * An exchange that fails without a whole answer rejects with a GraphError, so that callers check one class:
   * `new GraphError(504, 'timeout')` after `timeoutMs`, `new GraphError(502, 'connectionFailed', cause)` for a
   * connection that cannot be made or breaks. The cause must hold no URL and no bytes of the answer, which may carry a
   * token. GraphClient passes every rejection on as it is: only the transport knows which errors of its HTTP library
   * mean the connection and which a mistake in the request.
   */
  abstract send(r: GraphHttpRequest): Promise<GraphHttpResponse>;
}

const MAX_BYTES = 26_214_400;
const TIMEOUT_MS = 60_000;
/** Codes fetch also gives as the cause of 'fetch failed', for a request that it does not send. */
const CALLER_MISTAKES: ReadonlySet<unknown> = new Set(['ERR_INVALID_URL', 'UND_ERR_INVALID_ARG', 'UND_ERR_NOT_SUPPORTED', 'UND_ERR_REQ_CONTENT_LENGTH_MISMATCH']);

@Injectable(GraphTransport)
export class FetchGraphTransport extends GraphTransport {
  async send(r: GraphHttpRequest): Promise<GraphHttpResponse> {
    const requestHeaders = headersOf(r.headers);
    try {
      // fetch drops Authorization on a cross-origin redirect (a download's pre-authenticated URL).
      const res = await fetch(r.url, { method: r.method, headers: requestHeaders, ...(r.body !== undefined ? { body: bodyInit(r.body) } : {}), redirect: r.redirect ?? 'follow', signal: AbortSignal.timeout(r.timeoutMs ?? TIMEOUT_MS) });
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => (headers[k.toLowerCase()] = v));
      return { status: res.status, headers, body: await capped(res, r.maxBytes ?? MAX_BYTES) };
    } catch (err) {
      if (err instanceof Error && err.name === 'TimeoutError') throw new GraphError(504, 'timeout');
      const cause = connectionFailure(err);
      if (cause !== null) throw new GraphError(502, 'connectionFailed', cause);
      throw err instanceof TypeError ? refusalOf(err) : err;
    }
  }
}

/** Checked before fetch, whose error quotes the header it refuses: that can be the token. */
function headersOf(headers: Readonly<Record<string, string>>): Headers {
  try {
    return new Headers(headers);
  } catch {
    throw new TypeError('msgraph: a request header is invalid');
  }
}

const codeOf = (cause: unknown): string | undefined => (cause instanceof Error && 'code' in cause && typeof cause.code === 'string' ? cause.code : undefined);

/** Without the original as its cause: fetch quotes the URL it refuses, and that of an upload session is a secret. */
function refusalOf(err: TypeError): TypeError {
  const code = codeOf(err.cause);
  return new TypeError(`msgraph: fetch refused the request${code !== undefined ? ` (${code})` : ''}`);
}

/**
 * fetch throws a TypeError for a broken connection as for a mistake of the caller; only the cause tells them apart.
 * The answer is a copy with the name and the code alone: undici's HTTPParserError holds raw bytes of the answer.
 */
function connectionFailure(err: unknown): Error | null {
  if (!(err instanceof TypeError) || !(err.cause instanceof Error)) return null;
  const { cause } = err;
  const code = codeOf(cause);
  // An answer that is not HTTP is the one failure of a connection without a code.
  if (code === undefined ? cause.name !== 'HTTPParserError' : CALLER_MISTAKES.has(code)) return null;
  return Object.assign(new Error(code ?? cause.name), { name: cause.name }, code !== undefined ? { code } : {});
}

/** fetch's BodyInit takes only an ArrayBuffer-backed view; the same bytes are viewed again, a shared buffer is copied. */
function bodyInit(body: Uint8Array | string): Uint8Array<ArrayBuffer> | string {
  if (typeof body === 'string') return body;
  if (body.buffer instanceof ArrayBuffer) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  return new Uint8Array(body);
}

/** The body is held in memory, so it is counted while it arrives: Content-Length may be absent or wrong. */
async function capped(res: Response, max: number): Promise<Uint8Array> {
  if (Number(res.headers.get('content-length') ?? 0) > max) {
    await res.body?.cancel();
    throw new GraphTooLarge(max);
  }
  if (res.body === null) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new GraphTooLarge(max);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, size);
}
