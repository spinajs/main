import type { IdentityRef } from '@spinajs/authn/contracts';
import { ConsentRequired } from '@spinajs/authn-oidc';
import type { ProviderAccessToken, ProviderTokens } from '@spinajs/authn-oidc';
import { UnexpectedServerError } from '@spinajs/exceptions';

import type { GraphTransport } from './transport.js';

export abstract class GraphTokenSource {
  abstract token(scopes: readonly string[]): Promise<string>;
  /** Graph answered 401 to the token `token()` returned last: the next `token()` must not return it again. */
  abstract forget(): Promise<void>;
  /** The error of a request that Graph refuses with a fresh token too. */
  abstract refusal(scopes: readonly string[]): Error;
}

/** The user's own provider token (K4); a missing grant throws ConsentRequired naming `scopes`. */
export class DelegatedGraphTokenSource extends GraphTokenSource {
  protected last: ProviderAccessToken | null = null;

  constructor(
    protected readonly tokens: Pick<ProviderTokens, 'accessToken' | 'dropAccessToken' | 'consentUrl'>,
    protected readonly identity: IdentityRef,
    protected readonly provider: string,
    protected readonly action?: string,
  ) {
    super();
  }

  async token(scopes: readonly string[]): Promise<string> {
    this.last = await this.tokens.accessToken(this.identity, this.provider, scopes, this.action !== undefined ? { action: this.action } : {});
    return this.last.token;
  }

  async forget(): Promise<void> {
    const last = this.last;
    this.last = null;
    if (last !== null) await this.tokens.dropAccessToken(this.identity, this.provider, last);
  }

  refusal(scopes: readonly string[]): Error {
    return new ConsentRequired(this.provider, scopes, this.tokens.consentUrl(this.provider, scopes));
  }
}

export interface ClientSecretOptions {
  readonly tenantId: string;
  readonly clientId: string;
  readonly clientSecret: string;
  /** Default https://login.microsoftonline.com (national clouds differ). */
  readonly authority?: string;
}

/** App-only (client credentials, `/.default`): tenant-wide application permissions; only behind an explicit switch (way C). */
export class ClientSecretGraphTokenSource extends GraphTokenSource {
  protected cached: { token: string; expiresAt: number } | null = null;

  constructor(
    protected readonly transport: GraphTransport,
    protected readonly o: ClientSecretOptions,
    protected readonly now: () => Date = () => new Date(),
  ) {
    super();
  }

  async token(): Promise<string> {
    const now = this.now().getTime();
    if (this.cached && this.cached.expiresAt - now > 300_000) return this.cached.token;
    const authority = trimSlashes(this.o.authority ?? 'https://login.microsoftonline.com');
    const form = new URLSearchParams({ grant_type: 'client_credentials', client_id: this.o.clientId, client_secret: this.o.clientSecret, scope: 'https://graph.microsoft.com/.default' });
    const res = await this.transport.send({ method: 'POST', url: `${authority}/${encodeURIComponent(this.o.tenantId)}/oauth2/v2.0/token`, headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString() });
    const json = res.status === 200 ? parseTokenAnswer(res.body) : null;
    if (typeof json?.access_token !== 'string' || typeof json.expires_in !== 'number') throw new UnexpectedServerError(`msgraph: the client credentials grant answered HTTP ${res.status}`);
    this.cached = { token: json.access_token, expiresAt: now + json.expires_in * 1000 };
    return json.access_token;
  }

  async forget(): Promise<void> {
    this.cached = null;
  }

  refusal(): Error {
    return new UnexpectedServerError('msgraph: Microsoft Graph refuses the application token');
  }
}

/** A SyntaxError of JSON.parse quotes the input, and this input holds the token. */
function parseTokenAnswer(body: Uint8Array): { access_token?: unknown; expires_in?: unknown } | null {
  try {
    return JSON.parse(Buffer.from(body).toString('utf8')) as { access_token?: unknown; expires_in?: unknown } | null;
  } catch {
    return null;
  }
}

/** A loop, as presets.ts does: a regex over a run of slashes backtracks. */
export function trimSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s[end - 1] === '/') end--;
  return s.slice(0, end);
}
