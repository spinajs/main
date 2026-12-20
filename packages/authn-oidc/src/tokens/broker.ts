import type { AuthnAudit, AuthnAuditor } from '@spinajs/authn';
import { removeProviderTokens } from '@spinajs/authn';
import type { IdentityLinkStore, IdentityRef, PrincipalRef, ProviderTokenRecord, ProviderTokenStore } from '@spinajs/authn/contracts';
import { InvalidArgument, UnexpectedServerError } from '@spinajs/exceptions';

import { offlineScopeOf } from '../contracts.js';
import type { OidcHttpClient } from '../http/client.js';
import type { OidcProvider } from '../provider.js';
import { scopeTokens } from '../support.js';
import { clientSecretOf } from '../token/client-secret.js';
import type { OidcTokenSet } from '../token/exchange.js';
import { OidcGrantRefused, refreshTokens } from '../token/refresh.js';
import { ProviderAccessToken } from './access-token.js';
import { ConsentRequired, consentNeeded } from './errors.js';
import { missingScopes, widensOnRefresh } from './scopes.js';

/** An access token closer to its expiry than this is refreshed first. */
const FRESH_MS = 300_000;
const MAX_ROUNDS = 3;
/** RFC 6749 §5.2 codes an exception may name; any other `error` is provider text and stays out of it. */
const REGISTERED_ERRORS = new Set(['invalid_request', 'invalid_client', 'unauthorized_client', 'unsupported_grant_type', 'invalid_scope', 'server_error', 'temporarily_unavailable']);

export interface ProviderTokenBrokerDeps {
  readonly providers: ReadonlyMap<string, OidcProvider>;
  readonly store: ProviderTokenStore;
  readonly links: IdentityLinkStore;
  readonly http: OidcHttpClient;
  readonly audit: AuthnAuditor & Pick<AuthnAudit, 'publishDetached'>;
  consentUrl(provider: string, scopes: readonly string[]): string;
  now?(): Date;
}

interface Flight {
  readonly result: Promise<ProviderTokenRecord>;
  /** Started by another call, possibly for other scopes. */
  readonly joined: boolean;
}

/** K4 without a framework: hands out fresh provider access tokens (section 2.4). */
export class ProviderTokenBroker {
  protected readonly flights = new Map<string, Promise<ProviderTokenRecord>>();

  constructor(protected readonly d: ProviderTokenBrokerDeps) {}

  /** `opts.action`: the audited action the token is for (msgraph-http), copied to the `use` event. */
  public async accessToken(identity: IdentityRef, providerName: string, scopes?: readonly string[], opts: { readonly action?: string } = {}): Promise<ProviderAccessToken> {
    const provider = this.providerOf(providerName);
    const access = provider.options.access!;
    const wanted = scopes ?? access.scopes;
    const allowed = new Set([...access.scopes, ...access.incrementalScopes]);
    const foreign = wanted.filter((s) => !allowed.has(s));
    if (foreign.length > 0) throw new InvalidArgument(`authn-oidc: ${foreign.join(', ')} not in authn.oidc.providers.${providerName}.access`);

    let rec = await this.usable(identity, provider, wanted);
    let refreshed = false;
    // The flight this call joins may have been started for other scopes: its record is checked like any other, and a
    // record that does not cover these scopes starts this call's own flight.
    for (let round = 0; !this.covers(provider, rec, wanted); round++) {
      if (round === MAX_ROUNDS) throw new UnexpectedServerError(`authn-oidc: the ${provider.name} tokens kept changing during a refresh`);
      rec = await this.joinRefresh(identity, provider, wanted);
      refreshed = true;
    }
    const ctx = { now: this.now() };
    this.d.audit.publishDetached(ctx, { type: 'provider-token.use', outcome: 'success', identity, data: { provider: providerName, scopes: [...wanted], refreshed, ...(opts.action !== undefined ? { action: opts.action } : {}) } });
    return new ProviderAccessToken(rec.accessToken!, providerName, rec.scopes, rec.accessTokenExpiresAt, rec.version);
  }

  /**
   * The resource answered 401 to `token` (consent or sessions revoked at the provider): forgets that access token, so
   * the next `accessToken` refreshes and a refused refresh becomes ConsentRequired. Nothing happens when the row has
   * moved on since the token was read, or when `token` is of another provider.
   */
  public async dropAccessToken(identity: IdentityRef, providerName: string, token: ProviderAccessToken): Promise<void> {
    const provider = this.providerOf(providerName);
    if (token.provider !== providerName) return;
    if (token.version !== null) await this.d.store.dropAccessToken(identity, provider.name, token.version);
  }

  public remove(identity: IdentityRef, provider: string | undefined, reason: string, actor?: PrincipalRef): Promise<number> {
    return removeProviderTokens({ store: this.d.store, audit: this.d.audit }, { now: this.now() }, { identity, ...(provider !== undefined ? { provider } : {}), reason, ...(actor ? { actor } : {}) });
  }

  /** The stored record, or ConsentRequired when there is none, it is revoked, its subject is unlinked, or a missing scope cannot be added by a refresh. */
  protected async usable(identity: IdentityRef, provider: OidcProvider, wanted: readonly string[]): Promise<ProviderTokenRecord> {
    const rec = await this.d.store.get(identity, provider.name);
    if (!rec || rec.revokedAt !== null || (rec.refreshToken === null && !this.fresh(rec))) throw this.consent(provider.name, wanted);
    const link = await this.d.links.find(provider.options.strategy, rec.subject);
    if (!link || link.identity.type !== identity.type || link.identity.id !== identity.id) {
      await this.remove(identity, provider.name, 'identity.unlink');
      throw this.consent(provider.name, wanted);
    }
    const missing = missingScopes(provider.options.preset, wanted, rec.scopes);
    if (missing.length > 0 && !widensOnRefresh(provider.options.preset)) throw this.consent(provider.name, missing);
    return rec;
  }

  protected covers(provider: OidcProvider, rec: ProviderTokenRecord, wanted: readonly string[]): boolean {
    return this.fresh(rec) && missingScopes(provider.options.preset, wanted, rec.scopes).length === 0;
  }

  protected fresh(rec: ProviderTokenRecord): boolean {
    return rec.accessToken !== null && (rec.accessTokenExpiresAt === null || rec.accessTokenExpiresAt.getTime() - this.now().getTime() > FRESH_MS);
  }

  /** A joined flight's ConsentRequired names the scopes of the call that started it; this call judges the stored row for its own. */
  protected async joinRefresh(identity: IdentityRef, provider: OidcProvider, wanted: readonly string[]): Promise<ProviderTokenRecord> {
    const flight = this.singleFlight(identity, provider, () => this.refresh(identity, provider, wanted));
    try {
      return await flight.result;
    } catch (err) {
      if (!flight.joined || !(err instanceof ConsentRequired)) throw err;
      const rec = await this.usable(identity, provider, wanted);
      const refused = wanted.filter((w) => missingScopes(provider.options.preset, [w], err.missingScopes).length === 0);
      if (!this.covers(provider, rec, wanted) && refused.length > 0) throw this.consent(provider.name, refused);
      return rec;
    }
  }

  protected singleFlight(identity: IdentityRef, provider: OidcProvider, run: () => Promise<ProviderTokenRecord>): Flight {
    const key = JSON.stringify([identity.type, identity.id, provider.name]);
    const running = this.flights.get(key);
    if (running) return { result: running, joined: true };
    const result = run().finally(() => this.flights.delete(key));
    this.flights.set(key, result);
    return { result, joined: false };
  }

  protected async refresh(identity: IdentityRef, provider: OidcProvider, wanted: readonly string[]): Promise<ProviderTokenRecord> {
    for (let round = 0; round < MAX_ROUNDS; round++) {
      // Another flight, here or in another process, may have refreshed since the first read.
      const rec = await this.usable(identity, provider, wanted);
      if (this.covers(provider, rec, wanted)) return rec;
      if (rec.refreshToken === null) throw this.consent(provider.name, wanted);
      const set = await this.grant(identity, provider, rec, wanted);
      // The provider refused a refresh token that another writer has already replaced: read again.
      if (set === null) continue;
      const next = await this.d.store.saveIf(
        {
          identity,
          provider: provider.name,
          subject: rec.subject,
          accessToken: set.accessToken,
          accessTokenExpiresAt: set.expiresIn !== undefined ? new Date(this.now().getTime() + set.expiresIn * 1000) : null,
          refreshToken: set.refreshToken ?? rec.refreshToken,
          // D-FL2-5: the scopes the provider answered, else those of the grant the refresh token came from.
          scopes: set.scope !== undefined ? scopeTokens(set.scope) : rec.scopes,
        },
        rec.version,
      );
      if (next) {
        await this.d.audit.publishIn({ now: this.now() }, { type: 'provider-token.refresh', outcome: 'success', identity, data: { provider: provider.name, scopes: [...next.scopes] } });
        const missing = missingScopes(provider.options.preset, wanted, next.scopes);
        // The provider answered fewer scopes than asked: only the user can add them.
        if (missing.length > 0) throw this.consent(provider.name, missing);
        return next;
      }
    }
    throw new UnexpectedServerError(`authn-oidc: the ${provider.name} tokens kept changing during a refresh`);
  }

  /** Null when the provider answered `invalid_grant` for a row that is no longer the stored one. */
  protected async grant(identity: IdentityRef, provider: OidcProvider, rec: ProviderTokenRecord, wanted: readonly string[]): Promise<OidcTokenSet | null> {
    const access = provider.options.access!;
    const offline = offlineScopeOf(access.offline);
    const scopes = widensOnRefresh(provider.options.preset) ? [...new Set([...access.scopes, ...wanted, ...(offline !== null ? [offline] : [])])] : undefined;
    const endpoints = await provider.endpoints(this.now());
    try {
      return await refreshTokens(this.d.http, { endpoint: endpoints.token, clientId: provider.options.clientId, clientSecret: await clientSecretOf(provider, this.now()), auth: provider.options.tokenEndpointAuth, refreshToken: rec.refreshToken!, ...(scopes ? { scopes } : {}) });
    } catch (err) {
      if (!(err instanceof OidcGrantRefused)) throw err;
      const missing = missingScopes(provider.options.preset, wanted, rec.scopes);
      if (consentNeeded(err)) {
        throw this.consent(provider.name, missing.length > 0 ? missing : wanted);
      }
      if (err.error === 'invalid_grant') {
        // A provider that rotates with reuse detection answers this to the loser of a race, and a login or consent may
        // have stored a new grant meanwhile: only the row version this call read is revoked.
        if (!(await this.d.store.markRevoked(identity, provider.name, 'invalid_grant', rec.version))) return null;
        await this.d.audit.publishIn({ now: this.now() }, { type: 'provider-token.revoke', outcome: 'success', identity, reason: 'invalid_grant', data: { provider: provider.name } });
        throw this.consent(provider.name, wanted);
      }
      // The refusal itself is not attached: its message carries the provider's text. Entra's integer codes carry none.
      const codes = err.errorCodes.filter((c) => Number.isInteger(c));
      throw new UnexpectedServerError(`authn-oidc: the ${provider.name} token endpoint refused a refresh: ${REGISTERED_ERRORS.has(err.error) ? err.error : 'an unregistered error'}${codes.length > 0 ? ` (codes ${codes.join(', ')})` : ''}`);
    }
  }

  protected consent(provider: string, scopes: readonly string[]): ConsentRequired {
    return new ConsentRequired(provider, scopes, this.d.consentUrl(provider, scopes));
  }

  protected providerOf(name: string): OidcProvider {
    const p = this.d.providers.get(name);
    if (!p || p.options.access === null) throw new InvalidArgument(`authn-oidc: provider ${JSON.stringify(name)} has no access block in authn.oidc.providers`);
    return p;
  }

  protected now(): Date {
    return this.d.now ? this.d.now() : new Date();
  }
}
