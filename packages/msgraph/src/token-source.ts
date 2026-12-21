import type { IdentityRef } from '@spinajs/authn/contracts';
import { ConsentRequired } from '@spinajs/authn-oidc';
import type { ProviderAccessToken, ProviderTokens } from '@spinajs/authn-oidc';
import { InvalidOption, UnexpectedServerError } from '@spinajs/exceptions';

import type { GraphTransport } from './transport.js';
import { hasCredentials, trimSlashes } from './url.js';

export abstract class GraphTokenSource {
  abstract token(scopes: readonly string[]): Promise<string>;
  /** Graph answered 401 to the token `token()` returned last: the next `token()` must not return it again. */
  abstract forget(): Promise<void>;
  /** The error of a request that Graph refuses with a fresh token too. */
  abstract refusal(scopes: readonly string[]): Error;
}

/** The user's own provider token; a missing grant throws ConsentRequired naming `scopes`. */
export class DelegatedGraphTokenSource extends GraphTokenSource {
  protected last: ProviderAccessToken | null = null;
  protected dropping: Promise<void> | null = null;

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
    if (last !== null) {
      this.last = null;
      const dropping = this.tokens.dropAccessToken(this.identity, this.provider, last).catch((err: unknown) => {
        // The next refused request tries again, unless a newer token is being dropped by now.
        if (this.dropping === dropping) {
          this.last ??= last;
          this.dropping = null;
        }
        throw err;
      });
      this.dropping = dropping;
    }
    // A parallel request refused with the same token waits for the drop that is running: before it is stored,
    // token() would hand the same token out again.
    await this.dropping;
  }

  refusal(scopes: readonly string[]): Error {
    return new ConsentRequired(this.provider, scopes, this.tokens.consentUrl(this.provider, scopes));
  }
}

export interface ClientSecretOptions {
  readonly tenantId: string;
  readonly clientId: string;
  readonly clientSecret: string;
  /** Where the token comes from; default https://login.microsoftonline.com. A national cloud needs `graphEndpoint` too. */
  readonly authority?: string;
  /** Origin of the Graph the token is for; default https://graph.microsoft.com. */
  readonly graphEndpoint?: string;
}

/** App-only (client credentials, `/.default`): the application's own, tenant-wide permissions. */
export class ClientSecretGraphTokenSource extends GraphTokenSource {
  // Private names keep the secret and the token out of inspect and JSON.stringify.
  readonly #o: ClientSecretOptions;
  readonly #authority: string;
  readonly #scope: string;
  #cached: { token: string; expiresAt: number } | null = null;

  constructor(
    protected readonly transport: GraphTransport,
    o: ClientSecretOptions,
    protected readonly now: () => Date = () => new Date(),
  ) {
    super();
    this.#o = o;
    this.#authority = authorityOf(o.authority ?? 'https://login.microsoftonline.com');
    this.#scope = `${graphOrigin(o.graphEndpoint ?? 'https://graph.microsoft.com')}/.default`;
  }

  async token(): Promise<string> {
    const now = this.now().getTime();
    if (this.#cached && this.#cached.expiresAt - now > 300_000) return this.#cached.token;
    const form = new URLSearchParams({ grant_type: 'client_credentials', client_id: this.#o.clientId, client_secret: this.#o.clientSecret, scope: this.#scope });
    // A followed 307 or 308 would repeat the client secret to another address.
    const res = await this.transport.send({ method: 'POST', redirect: 'manual', url: `${this.#authority}/${encodeURIComponent(this.#o.tenantId)}/oauth2/v2.0/token`, headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString() });
    const json = res.status === 200 ? parseTokenAnswer(res.body) : null;
    if (typeof json?.access_token !== 'string' || typeof json.expires_in !== 'number') throw new UnexpectedServerError(`msgraph: the client credentials grant answered HTTP ${res.status}`);
    this.#cached = { token: json.access_token, expiresAt: now + json.expires_in * 1000 };
    return json.access_token;
  }

  async forget(): Promise<void> {
    this.#cached = null;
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

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

function authorityOf(value: string): string {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (url === null || hasCredentials(url) || !(url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname)))) throw new InvalidOption('msgraph: authority must be an https URL (http only on loopback)');
  return trimSlashes(value);
}

function graphOrigin(value: string): string {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (url?.protocol !== 'https:' || url.href !== `${url.origin}/`) throw new InvalidOption('msgraph: graphEndpoint must be an https origin, such as https://graph.microsoft.com');
  return url.origin;
}
