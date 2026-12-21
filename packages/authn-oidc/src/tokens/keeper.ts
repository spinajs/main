import type { AuthnAuditor } from '@spinajs/authn';
import type { AuthnContext, IdentityRef, IdentityStore, ProviderTokenStore } from '@spinajs/authn/contracts';
import type { Log } from '@spinajs/log';

import type { OidcProvider, OidcTokenCapture } from '../provider.js';
import type { CapturedTokenSet } from '../token/captured.js';

export type ProviderTokenGrant = 'login' | 'link' | 'reauth' | 'consent';

export interface ProviderTokenKeeperDeps {
  readonly store: ProviderTokenStore;
  readonly audit: AuthnAuditor;
  /** Tokens are kept only for a user account the store knows (V-2: never plan 4's `signup` pending identity). */
  readonly identities: Pick<IdentityStore, 'status'>;
  readonly log?: Pick<Log, 'warn'>;
}

const errorName = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

/** The store takes RFC 6749 scope-tokens only: an entry with white space in it is split, an empty one dropped. */
const scopeTokens = (scopes: readonly string[]): string[] => [...new Set(scopes.flatMap((s) => s.split(/\s+/)).filter((s) => s.length > 0))];

/** Saves the token set a finished flow captured, for the identity that flow proved. */
export class ProviderTokenKeeper {
  constructor(protected readonly d: ProviderTokenKeeperDeps) {}

  /**
   * False when nothing was captured, the store failed or the audit event was refused; the caller decides whether that
   * fails the flow (consent does, login does not: the consent route recovers the grant later). `asked`: the scopes the
   * authorization request named, used when the provider answers no `scope`.
   */
  public async keep(identity: IdentityRef, provider: OidcProvider, capture: OidcTokenCapture, ctx: AuthnContext, grant: ProviderTokenGrant, asked: readonly string[] = provider.options.scopes): Promise<boolean> {
    const captured = capture.tokens;
    if (!captured || provider.options.access === null) return false;
    // Taken before the first await: a hook the runner abandons on timeout must not leave the set for OidcLogin's fallback.
    delete capture.tokens;
    let scopes: readonly string[] | null;
    try {
      scopes = await this.save(identity, provider.name, captured, ctx, asked);
    } catch (err) {
      this.d.log?.warn({ provider: provider.name, errorName: errorName(err) }, 'authn-oidc: the ${provider} tokens could not be stored: ${errorName}');
      return false;
    }
    return scopes !== null && (await this.audited(identity, provider.name, ctx, grant, scopes));
  }

  /** The scopes saved, or null for an identity that keeps no tokens. */
  protected async save(identity: IdentityRef, provider: string, captured: CapturedTokenSet, ctx: AuthnContext, asked: readonly string[]): Promise<readonly string[] | null> {
    // A code sign-up's pending session carries { type: 'signup' } (plan 4): no unlink, ban or delete would ever remove its row.
    if (identity.type !== 'user') return null;
    const status = await this.d.identities.status(identity);
    if (!status.exists || status.deleted) return null;
    const { set, subject } = captured;
    const prev = await this.d.store.get(identity, provider);
    const sameSubject = prev !== null && prev.subject === subject && prev.revokedAt === null;
    // Google answers a refresh token only on the first grant (and after prompt=consent).
    const carriedOver = set.refreshToken === undefined && sameSubject && prev.refreshToken !== null;
    const refreshToken = set.refreshToken ?? (carriedOver ? prev.refreshToken : null);
    // D-FL2-5: the row never claims more than its refresh token was issued for, so earlier scopes count only with the earlier token.
    const scopes = scopeTokens(set.scope ?? (carriedOver ? [...prev.scopes, ...asked] : asked));
    await this.d.store.save({
      identity,
      provider,
      subject,
      accessToken: set.accessToken,
      accessTokenExpiresAt: set.expiresIn !== undefined ? new Date(ctx.now.getTime() + set.expiresIn * 1000) : null,
      refreshToken,
      scopes,
    });
    return scopes;
  }

  /** A blocking audit listener that refuses the event removes the set again: a token set without its audit record is not kept. */
  protected async audited(identity: IdentityRef, provider: string, ctx: AuthnContext, grant: ProviderTokenGrant, scopes: readonly string[]): Promise<boolean> {
    try {
      await this.d.audit.publishIn(ctx, { type: grant === 'consent' ? 'provider-token.consent' : 'provider-token.store', outcome: 'success', identity, data: { provider, grant, scopes: [...scopes] } });
      return true;
    } catch (err) {
      this.d.log?.warn({ provider, errorName: errorName(err) }, 'authn-oidc: the ${provider} tokens were removed again because their audit event failed: ${errorName}');
      try {
        await this.d.store.remove(identity, provider);
      } catch (removeErr) {
        this.d.log?.warn({ provider, errorName: errorName(removeErr) }, 'authn-oidc: the ${provider} tokens stayed stored without an audit event: ${errorName}');
      }
      return false;
    }
  }

  protected readonly held = new Map<string, Set<OidcTokenCapture>>();
  protected readonly byFlow = new Map<string, OidcTokenCapture>();

  /**
   * Makes a login's capture visible to ProviderTokenLoginHook until the returned release runs. `flow`, the raw flow
   * cookie, lets `adopt` find the capture again when the strategy filled a copy of it.
   */
  public hold(provider: string, capture: OidcTokenCapture, flow?: string): () => void {
    const set = this.held.get(provider) ?? new Set<OidcTokenCapture>();
    set.add(capture);
    this.held.set(provider, set);
    if (flow !== undefined) this.byFlow.set(flow, capture);
    return () => {
      set.delete(capture);
      if (set.size === 0 && this.held.get(provider) === set) this.held.delete(provider);
      if (flow !== undefined && this.byFlow.get(flow) === capture) this.byFlow.delete(flow);
    };
  }

  /**
   * An `authn.login` hook hands the strategy a copy of the credentials (hookCopy), so `complete` fills a copy of the
   * held capture: its token set moves to the capture held for the same flow.
   */
  public adopt(flow: string, filled: OidcTokenCapture): void {
    const held = this.byFlow.get(flow);
    if (!held || held === filled || !filled.tokens) return;
    held.tokens = filled.tokens;
    delete filled.tokens;
  }

  /** The hook input carries copies, not the capture: match the held capture by provider and the verified subject. */
  public async keepHeld(input: { readonly identity: IdentityRef; readonly strategy: string; readonly external?: { readonly provider: string; readonly subject: string } }, ctx: AuthnContext, providers: ReadonlyMap<string, OidcProvider>): Promise<void> {
    if (!input.external || !input.strategy.startsWith('oidc:')) return;
    const provider = providers.get(input.strategy.slice('oidc:'.length));
    if (!provider) return;
    for (const capture of this.held.get(provider.name) ?? []) {
      if (capture.tokens?.subject === input.external.subject) await this.keep(input.identity, provider, capture, ctx, 'login');
    }
  }
}
