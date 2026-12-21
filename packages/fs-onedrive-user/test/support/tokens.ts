import { AuthnAudit, MemoryNonceStore } from '@spinajs/authn';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { MemoryLinkStore, MemoryProviderTokenStore } from '@spinajs/authn-testing';
import { buildOidcOptions, OidcHttpClient, OidcProvider, ProviderTokenBroker, ProviderTokens } from '@spinajs/authn-oidc';
import type { ConfiguredOidc, OidcHttpResponse, ProviderAccessToken } from '@spinajs/authn-oidc';

const TENANT = '0b7e7c6d-5a4b-4c3d-8e2f-1a0b9c8d7e6f';
const ISSUER = `https://login.microsoftonline.com/${TENANT}/v2.0`;
const HOUR = 3600;

const CONFIG: ConfiguredOidc = {
  providers: {
    corp: {
      preset: 'entra',
      tenant: TENANT,
      clientId: 'client',
      clientSecret: { secret: 'client-secret-of-the-login' },
      access: { scopes: ['Files.Read', 'Files.ReadWrite'], incrementalScopes: [] },
      clockSkewSeconds: 30,
      algorithms: ['RS256'],
      requiredClaims: {},
      authorizationParams: {},
      linking: { jit: false, byVerifiedEmail: false },
    },
  },
  redirects: { success: '/', failure: '/' },
};

/** Entra's token endpoint: a refresh answers the scopes the user has consented to, or asks for consent. */
class FakeEntra extends OidcHttpClient {
  public readonly consented = new Map<string, readonly string[]>();
  public refreshes = 0;
  protected issued = 0;

  constructor(protected readonly accept: (token: string, user: string) => void) {
    super();
  }

  public async getJson(): Promise<OidcHttpResponse> {
    return { status: 200, json: { issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/keys` } };
  }

  public async postForm(_url: string, form: Readonly<Record<string, string>>): Promise<OidcHttpResponse> {
    this.refreshes++;
    const user = form.refresh_token.replace('refresh-', '');
    const consented = this.consented.get(user);
    if (!consented) return { status: 400, json: { error: 'invalid_grant' } };
    const missing = form.scope.split(' ').filter((s) => s !== 'offline_access' && !consented.includes(s));
    if (missing.length > 0) return { status: 400, json: { error: 'invalid_grant', error_codes: [65001] } };
    return { status: 200, json: { token_type: 'Bearer', access_token: this.issue(user), expires_in: HOUR, scope: consented.join(' ') } };
  }

  public issue(user: string): string {
    const token = `access-${user}-${++this.issued}`;
    this.accept(token, user);
    return token;
  }
}

/** The real broker over stores in memory. One instance stays in DI; `reset()` starts each test. */
export class TestProviderTokens extends ProviderTokens {
  public entra: FakeEntra;
  /** `<user>:<scope>` of every token asked for. */
  public asked: string[];
  protected store: MemoryProviderTokenStore;
  protected links: MemoryLinkStore;
  protected clock: number;

  public reset(accept: (token: string, user: string) => void): void {
    this.entra = new FakeEntra(accept);
    this.asked = [];
    this.store = new MemoryProviderTokenStore();
    this.links = new MemoryLinkStore();
    this.clock = Date.now();
    const provider = new OidcProvider(buildOidcOptions(CONFIG, 'production').providers.get('corp')!, this.entra, new MemoryNonceStore(), false);
    this.broker = new ProviderTokenBroker({
      providers: new Map([['corp', provider]]),
      store: this.store,
      links: this.links,
      http: this.entra,
      audit: AuthnAudit.over([]),
      consentUrl: (p, s) => this.consentUrl(p, s),
      now: () => new Date(this.clock),
    });
  }

  /** The user signed in and granted `scopes`. */
  public async grant(user: string, scopes: readonly string[] = ['Files.Read', 'Files.ReadWrite']): Promise<void> {
    const identity: IdentityRef = { type: 'user', id: user };
    this.entra.consented.set(user, scopes);
    await this.links.link(identity, { provider: 'oidc:corp', subject: `sub-${user}` });
    await this.store.save({ identity, provider: 'corp', subject: `sub-${user}`, accessToken: this.entra.issue(user), accessTokenExpiresAt: new Date(this.clock + HOUR * 1000), refreshToken: `refresh-${user}`, scopes });
  }

  /** No provider of the login has an `access` block. */
  public withoutAccess(): void {
    this.broker = null;
  }

  public advance(seconds: number): void {
    this.clock += seconds * 1000;
  }

  public override consentUrl(provider: string, scopes: readonly string[]): string {
    return `/auth/oidc/${provider}/consent?scopes=${encodeURIComponent(scopes.join(' '))}`;
  }

  public override accessToken(identity: IdentityRef, provider: string, scopes?: readonly string[]): Promise<ProviderAccessToken> {
    this.asked.push(`${identity.id}:${scopes?.join(' ')}`);
    return super.accessToken(identity, provider, scopes);
  }
}
