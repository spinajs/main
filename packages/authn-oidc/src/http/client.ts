import { Autoinject, Injectable } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { appEnvOf } from '@spinajs/authn-session';
import { InvalidArgument, UnexpectedServerError } from '@spinajs/exceptions';

import { isRelaxedEnv } from '../support.js';

export type OidcHttpHeaders = Readonly<Record<string, string>>;

export interface OidcHttpResponse {
  readonly status: number;
  /** The parsed JSON body. */
  readonly json: unknown;
}

/**
 * Every request authn-oidc sends to a provider (discovery, JWKS, token, userinfo) goes through this port, so tests can
 * play the provider in memory. Implementations throw an UnexpectedServerError on a transport failure or a body that is
 * not JSON, and keep the request and the answer out of it: either can hold a token. The callers check the status, the
 * URL scheme and the shape.
 */
export abstract class OidcHttpClient {
  abstract getJson(url: string, headers?: OidcHttpHeaders): Promise<OidcHttpResponse>;
  abstract postForm(url: string, form: Readonly<Record<string, string>>, headers?: OidcHttpHeaders): Promise<OidcHttpResponse>;
}

export const OIDC_HTTP_TIMEOUT_MS = 5_000;
export const OIDC_HTTP_MAX_BODY_BYTES = 1024 * 1024;

// Not exported: callers check UnexpectedServerError. The names are for the login log, which prints only an error's name.
class OidcRequestFailed extends UnexpectedServerError {}
class OidcRequestTimeout extends UnexpectedServerError {}

/** Only the name and the code go on: an error of fetch can quote a header or hold raw bytes of the answer, so a token. */
function transportFailure(host: string, err: unknown): never {
  const source = err instanceof Error && err.cause instanceof Error ? err.cause : err;
  const name = source instanceof Error ? source.name : typeof source;
  const code = source instanceof Error && 'code' in source && typeof source.code === 'string' ? source.code : undefined;
  const cause = Object.assign(new Error(code ?? name), { name }, code !== undefined ? { code } : {});
  if (name === 'TimeoutError') throw new OidcRequestTimeout(`authn-oidc: ${host} did not answer within ${OIDC_HTTP_TIMEOUT_MS} ms`, cause);
  throw new OidcRequestFailed(`authn-oidc: the request to ${host} failed (${code ?? name})`, cause);
}

/** A body that has already failed rejects its cancel with the raw error, and the answer is refused anyway. */
const ignoreCancel = (): void => undefined;

/**
 * Global fetch; https only unless the env is development or test, no redirects (a redirect answer is a failure), JSON
 * answers only, a timeout and a body cap.
 */
@Injectable(OidcHttpClient)
export class FetchOidcHttpClient extends OidcHttpClient {
  @Autoinject(Configuration, { optional: true })
  protected Configuration: Configuration | undefined;

  /** @param relaxed - allow http; default: from the app env as authn-session reads it (none set: production) */
  constructor(protected readonly relaxed?: boolean) {
    super();
  }

  protected allowsHttp(): boolean {
    return this.relaxed ?? (this.Configuration ? isRelaxedEnv(appEnvOf(this.Configuration)) : false);
  }

  public async getJson(url: string, headers: OidcHttpHeaders = {}): Promise<OidcHttpResponse> {
    return this.send(url, { method: 'GET', headers: { ...headers, accept: 'application/json' } });
  }

  public async postForm(url: string, form: Readonly<Record<string, string>>, headers: OidcHttpHeaders = {}): Promise<OidcHttpResponse> {
    return this.send(url, {
      method: 'POST',
      headers: { ...headers, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
    });
  }

  protected async send(url: string, init: RequestInit): Promise<OidcHttpResponse> {
    const { protocol, hostname } = new URL(url);
    if (protocol !== 'https:' && !(protocol === 'http:' && this.allowsHttp())) {
      throw new InvalidArgument(`authn-oidc: refused to fetch a ${protocol} URL`);
    }
    const response = await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(OIDC_HTTP_TIMEOUT_MS) }).catch((err: unknown) => transportFailure(hostname, err));
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(ignoreCancel);
      throw new UnexpectedServerError(`authn-oidc: the provider answered a redirect (HTTP ${response.status})`);
    }
    if (!/^application\/([a-z0-9.+-]+\+)?json\s*(;|$)/i.test(response.headers.get('content-type') ?? '')) {
      await response.body?.cancel().catch(ignoreCancel);
      throw new UnexpectedServerError(`authn-oidc: the provider answered HTTP ${response.status} without a JSON content type`);
    }
    const text = await this.readCapped(response, hostname);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new UnexpectedServerError(`authn-oidc: the provider answered HTTP ${response.status} without a JSON body`);
    }
    return { status: response.status, json };
  }

  /** @param host - named in the error of a connection that breaks in the body */
  protected async readCapped(response: Response, host = 'the provider'): Promise<string> {
    if (!response.body) {
      return '';
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read().catch((err: unknown) => transportFailure(host, err));
      if (done) break;
      size += value.byteLength;
      if (size > OIDC_HTTP_MAX_BODY_BYTES) {
        await reader.cancel().catch(ignoreCancel);
        throw new UnexpectedServerError('authn-oidc: the provider answer is too large');
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
}
