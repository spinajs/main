import { AsyncService, Autoinject, PerChildInstance } from '@spinajs/di';
import { Hooks } from '@spinajs/hooks';
import { principalKey, sameRef } from '@spinajs/principal';

import { isNonEmptyString, isPlainObject, KeyedMutex } from '@spinajs/util';

import type { AuthnContext, Credentials, ExternalSubject, IdentityRef } from '../contracts/credentials.js';
import { errorClass } from '../support/guards.js';
import { restoreHandle, statusRefusal } from '../support/identity.js';
import { KeyRegistry } from '../contracts/keys.js';
import type { KeyRecord } from '../contracts/keys.js';
import { IdentityLinkStore } from '../contracts/link.js';
import type { IdentityLink } from '../contracts/link.js';
import { IdentityStore, PasswordCredentialStore } from '../contracts/identity.js';
import { SessionIssuer } from '../contracts/session.js';
import type { SessionHandle } from '../contracts/session.js';
import { AuthnAudit } from '../audit/authn-audit.js';
import { FreshAuthCheck } from '../freshauth/fresh-auth-check.js';
import { hookRefusalOf, hookView } from '../hooks.js';

type Refused = { readonly ok: false };

export type LinkResult = { readonly ok: true; readonly link: IdentityLink } | Refused;

type Holder = { readonly identity: IdentityRef; readonly session?: string };

type Guarded = { readonly holder?: Holder; readonly refused?: string };

const ACTIONS = { 'identity.link': 'authn.link', 'identity.unlink': 'authn.unlink' } as const;

type LinkEvent = keyof typeof ACTIONS;

const usable = (k: KeyRecord, owner: IdentityRef, now: Date): boolean => isPlainObject(k) && isPlainObject(k.owner) && sameRef(k.owner, owner) && k.revokedAt === undefined && (k.expiresAt === undefined || (k.expiresAt instanceof Date && now.getTime() < k.expiresAt.getTime()));

/**
 * Explicit linking and unlinking of external subjects (A19, design §22.12). Both need the identity's own active
 * session, not an impersonation, with fresh auth or an inline re-authentication, and a context with
 * `purpose: 'link'`. `external` must come from a verified external login (the OIDC callback): this service cannot
 * check that the caller controls the subject.
 *
 * Refusals answer `{ ok: false }` only, so the answer never says whether a subject is linked to someone else; the
 * reason goes to audit. Unlinking is owner-bound and never removes the last usable credential: a password, another
 * link, or a key that is neither revoked nor expired (keys count only when a KeyRegistry is registered). Unlinks of
 * one identity run one at a time in one service; across processes, or containers that share a link store, that store
 * must guard the check and delete.
 * Usable means present: a link whose provider is no longer configured, or a password or key without a listed
 * strategy for it, still counts.
 *
 * The holder's status is checked as at login (D4b), so a banned identity with a live session changes nothing.
 *
 * One per container (D11).
 */
@PerChildInstance()
export class AccountLinkService extends AsyncService {
  @Autoinject(IdentityLinkStore, { check: true })
  protected Links: IdentityLinkStore;

  @Autoinject(SessionIssuer, { check: true })
  protected Sessions: SessionIssuer;

  @Autoinject(IdentityStore, { check: true })
  protected Identities: IdentityStore;

  @Autoinject(PasswordCredentialStore, { optional: true })
  protected Passwords: PasswordCredentialStore | undefined;

  @Autoinject(KeyRegistry, { optional: true })
  protected Keys: KeyRegistry | undefined;

  @Autoinject(FreshAuthCheck)
  protected Fresh: FreshAuthCheck;

  @Autoinject(AuthnAudit)
  protected Auditor: AuthnAudit;

  @Autoinject(Hooks)
  protected Hooks: Hooks;

  // Two parallel unlinks must not both see the other link as the remaining credential.
  private readonly unlinking = new KeyedMutex<string>();

  /** `reauth` is verified only when the session is not fresh. */
  public link(session: SessionHandle, external: ExternalSubject, ctx: AuthnContext, reauth?: Credentials): Promise<LinkResult> {
    return this.changeLinks('identity.link', session, ctx, reauth, async (holder) => {
      if (!isPlainObject(external) || !isNonEmptyString(external.provider) || !isNonEmptyString(external.subject)) return this.refuse(ctx, 'identity.link', 'invalid_subject', holder);
      if (!this.Hooks.has('authn.link')) return this.linkTo(holder, external, ctx);
      return this.Hooks.run('authn.link', { session: hookView(session), external: hookView(external), ctx: hookView(ctx) }, () => this.linkTo(holder, external, ctx), { mutable: [] });
    });
  }

  private async linkTo(holder: Holder, external: ExternalSubject, ctx: AuthnContext): Promise<LinkResult> {
    const taken = await this.Links.find(external.provider, external.subject);
    if (taken) return this.refuse(ctx, 'identity.link', sameRef(taken.identity, holder.identity) ? 'already_linked' : 'linked_elsewhere', holder);
    // The store's unique (provider, subject) index decides a race between two links of one subject; its error lands in link().
    const link = await this.Links.link(holder.identity, external);
    await this.Auditor.publishIn(ctx, { type: 'identity.link', outcome: 'success', ...holder, data: { provider: link.provider, link: link.id } });
    return { ok: true, link };
  }

  /** `reauth` is verified only when the session is not fresh. */
  public unlink(session: SessionHandle, linkId: string, ctx: AuthnContext, reauth?: Credentials): Promise<{ ok: boolean }> {
    return this.changeLinks('identity.unlink', session, ctx, reauth, async (holder) => {
      if (!this.Hooks.has('authn.unlink')) return this.unlinkFrom(holder, linkId, ctx);
      return this.Hooks.run('authn.unlink', { session: hookView(session), linkId, ctx: hookView(ctx) }, () => this.unlinkFrom(holder, linkId, ctx), { mutable: [] });
    });
  }

  private unlinkFrom(h: Holder, linkId: string, ctx: AuthnContext): Promise<{ ok: boolean }> {
    return this.unlinking.runExclusive(principalKey(h.identity), async () => {
      // Found among the holder's own links, never by id alone.
      const own = await this.Links.list(h.identity);
      const target = isNonEmptyString(linkId) ? own.find((l) => l.id === linkId) : undefined;
      if (!target) return this.refuse(ctx, 'identity.unlink', 'unknown_link', h);
      if (!(await this.hasOtherCredential(h.identity, own.length - 1, ctx.now))) return this.refuse(ctx, 'identity.unlink', 'last_credential', h);
      await this.Links.unlink(target.id);
      await this.Auditor.publishIn(ctx, { type: 'identity.unlink', outcome: 'success', ...h, data: { provider: target.provider, link: target.id } });
      return { ok: true };
    });
  }

  /** Runs `change` for the holder of `session` when it may change its links, and audits every other outcome as a refusal. */
  private async changeLinks<T>(type: LinkEvent, session: SessionHandle, ctx: AuthnContext, reauth: Credentials | undefined, change: (holder: Holder) => Promise<T>): Promise<T | Refused> {
    let holder: Holder | undefined;
    try {
      const guard = await this.guard(session, ctx, reauth);
      holder = guard.holder;
      if (guard.refused !== undefined || !holder) return await this.refuse(ctx, type, guard.refused ?? 'not_active', holder);
      return await change(holder);
    } catch (err) {
      const stopped = hookRefusalOf(err, ACTIONS[type]);
      if (stopped) return this.refuse(ctx, type, stopped.reason, holder, stopped.data);
      return this.refuse(ctx, type, 'store_error', holder, { error: errorClass(err) });
    }
  }

  /** The session's identity, and the audit reason when it may not change its links. */
  private async guard(session: SessionHandle, ctx: AuthnContext, reauth?: Credentials): Promise<Guarded> {
    const stored = await restoreHandle(this.Sessions, session);
    if (!stored || stored.handle.state !== 'active') return { refused: 'not_active' };
    const holder: Holder = { identity: stored.identity, ...(isNonEmptyString(stored.facts.sessionHandle) ? { session: stored.facts.sessionHandle } : {}) };
    if (ctx.purpose !== 'link') return { holder, refused: 'wrong_purpose' };
    // An impersonator acting as the target must not attach a login of their own to it.
    if (stored.facts.impersonator !== undefined) return { holder, refused: 'impersonating' };
    const status = await statusRefusal(this.Identities, holder.identity);
    if (status) return { holder, refused: status };
    if (!(await this.Fresh.check(session, { ...ctx, purpose: 'reauth' }, reauth))) return { holder, refused: 'not_fresh' };
    return { holder };
  }

  private async hasOtherCredential(id: IdentityRef, otherLinks: number, now: Date): Promise<boolean> {
    if (otherLinks > 0) return true;
    if (this.Passwords && isNonEmptyString(await this.Passwords.get(id))) return true;
    if (!this.Keys) return false;
    const keys: unknown = await this.Keys.list(id);
    return Array.isArray(keys) && keys.some((k: KeyRecord) => usable(k, id, now));
  }

  private async refuse(ctx: AuthnContext, type: LinkEvent, reason: string, holder?: Holder, data?: Readonly<Record<string, unknown>>): Promise<Refused> {
    await this.Auditor.publishIn(ctx, { type, outcome: 'failure', reason, ...(holder ?? {}), ...(data ? { data } : {}) });
    return { ok: false };
  }
}
