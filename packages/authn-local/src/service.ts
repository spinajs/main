import { Autoinject, Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import './register-schema.js';
import { AuthnAudit } from '@spinajs/authn/audit';
import type { AuthnEventBody } from '@spinajs/authn/audit';
import { errorClassOf } from '@spinajs/exceptions';
import { Log, Logger } from '@spinajs/log-common';
import { Hooks } from '@spinajs/hooks';
import { hookRefusalOf } from '@spinajs/authn/hooks';
import { AuthnThrottle, IdentityStore, PasswordCredentialStore, PasswordService, identityThrottleKeys, ipv6PrefixOf, sameRef } from '@spinajs/authn/contracts';
import type {
  AuthnContext,
  IdentityRef,
  InviteLink,
  MailRequestResult,
  PasswordChangeResult,
  PasswordExpiry,
  PasswordPolicy,
  PasswordPolicyContext,
  PasswordResetResult,
  PasswordSetResult,
  PasswordViolation,
  PrincipalRef,
  SessionHandle,
} from '@spinajs/authn/contracts';

import type { PasswordChangeOutput } from './hooks.js';
import { eligible } from './eligible.js';
import { EXPIRED_PASSWORD_MARKER, PasswordHasher } from './hasher.js';
import { identifiersOf } from './identifiers.js';
import { AuthnMailRequests } from './mail/requests.js';
import { LocalPasswordResetService } from './password-reset.js';
import { isLoginLength, LocalPasswordPolicy } from './policy.js';
import { CredentialRevocation } from './revocation.js';

const INVALID = { status: 'invalid' } as const;

@Injectable(PasswordService)
export class LocalPasswordService extends PasswordService {
  @Config('authn.throttle.ipv6Prefix')
  protected ThrottleIpv6Prefix: unknown;

  @Config('http.throttle.ipv6Prefix')
  protected HttpIpv6Prefix: unknown;

  @Config('authn.local.reset.ttlSeconds')
  protected ResetTtlSeconds: number;

  @Logger('authn-local')
  protected Log: Log;

  @Autoinject(AuthnAudit)
  protected Audit: AuthnAudit;

  @Autoinject(IdentityStore)
  protected Identities: IdentityStore;

  @Autoinject(PasswordCredentialStore)
  protected Passwords: PasswordCredentialStore;

  @Autoinject(CredentialRevocation)
  protected Revocation: CredentialRevocation;

  @Autoinject(AuthnThrottle)
  protected Throttle: AuthnThrottle;

  @Autoinject(PasswordHasher)
  protected Hasher: PasswordHasher;

  @Autoinject(LocalPasswordPolicy)
  protected Policy: LocalPasswordPolicy;

  @Autoinject(Hooks)
  protected Hooks: Hooks;

  @Autoinject(AuthnMailRequests)
  protected Mails: AuthnMailRequests;

  @Autoinject(LocalPasswordResetService)
  protected Resets: LocalPasswordResetService;

  /** D9. Keeps every API and agent token (H32). */
  public async change(id: IdentityRef, oldPassword: string, newPassword: string, session: SessionHandle, ctx: AuthnContext): Promise<PasswordChangeResult> {
    const violations = await this.Policy.check(newPassword, await identifiersOf(this.Identities, id));
    if (violations.length > 0) {
      await this.audit(ctx, { type: 'password.change', outcome: 'failure', identity: id, reason: 'policy' });
      return { status: 'rejected', violations };
    }

    const restored = await this.Revocation.sessions().restore(session.id);
    if (!restored || restored.handle.state !== 'active' || !sameRef(restored.identity, id)) {
      await this.audit(ctx, { type: 'password.change', outcome: 'failure', identity: id, reason: 'session' });
      return INVALID;
    }
    const handle = restored.facts.sessionHandle;

    // An impersonator never changes the target's credentials, even knowing the old password; refused before the throttle so it
    // cannot back off the target's own reauth key.
    const impersonator = restored.facts.impersonator;
    if (impersonator !== undefined) {
      await this.audit(ctx, { type: 'password.change', outcome: 'failure', identity: id, actor: impersonator, reason: 'impersonation', session: handle });
      return INVALID;
    }

    try {
      // The rotated session id is a credential: the after hooks see only the status.
      return await this.Hooks.run('authn.password.change', { id, session, ctx }, () => this.verifyAndChange(id, oldPassword, newPassword, session, ctx, handle), {
        mutable: [],
        output: (r: PasswordChangeResult): PasswordChangeOutput => (r.status === 'changed' ? { status: 'changed' } : r),
      });
    } catch (err) {
      const refusal = hookRefusalOf(err, 'authn.password.change');
      if (!refusal) throw err;
      await this.audit(ctx, { type: 'password.change', outcome: 'failure', identity: id, reason: refusal.reason, session: handle });
      return { status: 'refused', code: refusal.code };
    }
  }

  /** The throttled re-authentication with the old password, then the change itself. */
  protected async verifyAndChange(id: IdentityRef, oldPassword: string, newPassword: string, session: SessionHandle, ctx: AuthnContext, handle: string | undefined): Promise<PasswordChangeResult> {
    const sessions = this.Revocation.sessions();
    const keys = identityThrottleKeys(id, ctx, this.ipv6Prefix);
    const gate = await this.Throttle.attempt(keys, 'reauth', ctx);
    if (!gate.allowed) {
      await this.audit(ctx, { type: 'password.change', outcome: 'failure', identity: id, reason: 'throttled', session: handle });
      return { status: 'throttled', retryAfterSeconds: gate.retryAfterSeconds };
    }

    const verified = await this.verifiedHash(id, oldPassword);
    if (verified === null) {
      await this.audit(ctx, { type: 'password.change', outcome: 'failure', identity: id, reason: 'wrong_password', session: handle });
      return INVALID;
    }
    await this.Throttle.succeed(keys, 'reauth');

    // Only over the hash the old password matched: an expiry, reset or set that landed meanwhile wins, and the old password
    // must not buy a new one after it (A30). No retry: the old password no longer verifies.
    if (!(await this.storePassword(id, newPassword, verified))) {
      await this.audit(ctx, { type: 'password.change', outcome: 'failure', identity: id, reason: 'stale', session: handle });
      return INVALID;
    }
    await sessions.revokeAll(id, { except: session, includeImpersonations: true });
    const rotated = await sessions.rotate(session);

    await this.audit(ctx, { type: 'password.change', outcome: 'success', identity: id, session: handle });
    return { status: 'changed', session: rotated };
  }

  /** D14. Not a voluntary change: every session and, with reset.revokeTokens, every token goes. */
  public async set(id: IdentityRef, newPassword: string, ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef; readonly newIdentity?: boolean }): Promise<PasswordSetResult> {
    const violations = await this.Policy.check(newPassword, await identifiersOf(this.Identities, id));
    if (violations.length > 0) {
      return { status: 'rejected', violations };
    }

    const actor = opts?.actor ? { actor: opts.actor } : {};
    try {
      return await this.Hooks.run('authn.password.set', { id, ...actor, ctx }, () => this.setNow(id, newPassword, ctx, opts?.actor, opts?.newIdentity), { mutable: [] });
    } catch (err) {
      const refusal = hookRefusalOf(err, 'authn.password.set');
      if (!refusal) throw err;
      // The hash a set makes: a refusal nested in a registration then costs what the taken address's spent hash does.
      await this.Hasher.hash(newPassword);
      await this.audit(ctx, { type: 'password.change', outcome: 'failure', identity: id, ...actor, reason: refusal.reason, data: { cause: 'set' } });
      return { status: 'refused', code: refusal.code };
    }
  }

  protected async setNow(id: IdentityRef, newPassword: string, ctx: AuthnContext, actor?: PrincipalRef, newIdentity = false): Promise<PasswordSetResult> {
    if (!newIdentity) this.Revocation.assertRevocable();
    await this.storePassword(id, newPassword);
    if (!newIdentity) await this.Revocation.revoke(id, ctx, actor);

    await this.audit(ctx, { type: 'password.change', outcome: 'success', identity: id, ...(actor ? { actor } : {}), data: { cause: 'set' } });
    return { status: 'set' };
  }

  public check(password: string, ctx?: PasswordPolicyContext): Promise<readonly PasswordViolation[]> {
    return this.Policy.check(password, ctx);
  }

  public policy(): PasswordPolicy {
    return this.Policy.policy();
  }

  public requestReset(login: string, ctx: AuthnContext): Promise<MailRequestResult> {
    return this.Resets.requestReset(login, ctx);
  }

  public redeemReset(login: string, secret: string, newPassword: string, ctx: AuthnContext): Promise<PasswordResetResult> {
    return this.Resets.redeemReset(login, secret, newPassword, ctx);
  }

  public invite(id: IdentityRef, ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef }): Promise<void> {
    return this.Resets.invite(id, ctx, opts);
  }

  public inviteLink(id: IdentityRef, ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef; readonly mail?: boolean }): Promise<InviteLink> {
    return this.Resets.inviteLink(id, ctx, opts);
  }

  public assertInviteLinkUrl(): void {
    this.Resets.assertInviteLinkUrl();
  }

  public notifyAccountExists(id: IdentityRef, ctx: AuthnContext): Promise<void> {
    return this.Resets.notifyAccountExists(id, ctx);
  }

  /** D15. `admin` revokes tokens under reset.revokeTokens and mails only with `sendReset`; `aged` keeps tokens (H32) and mails. */
  public async expire(id: IdentityRef, opts: PasswordExpiry, ctx: AuthnContext): Promise<void> {
    try {
      // An aged password expires whatever a hook says.
      await this.Hooks.run('authn.password.expire', { id, opts, ctx }, () => this.expireNow(id, opts, ctx), { mutable: [], refusable: opts.cause !== 'aged' });
    } catch (err) {
      const refusal = hookRefusalOf(err, 'authn.password.expire');
      if (refusal) {
        const actor = opts.cause === 'admin' ? opts.actor : undefined;
        await this.audit(ctx, { type: 'password.change', outcome: 'failure', identity: id, ...(actor ? { actor } : {}), reason: refusal.reason, data: { cause: opts.cause, expired: false } });
      }
      throw err;
    }
  }

  protected async expireNow(id: IdentityRef, opts: PasswordExpiry, ctx: AuthnContext): Promise<void> {
    // The job skips marked identities, so for `aged` the marker goes after the revoke: a failed revoke leaves the identity
    // unmarked for the next run. An admin sees the error and retries, so there the password dies first.
    if (opts.cause === 'aged') {
      await this.Revocation.revokeSessions(id);
      await this.Passwords.set(id, EXPIRED_PASSWORD_MARKER);
    } else {
      this.Revocation.assertRevocable();
      await this.Passwords.set(id, EXPIRED_PASSWORD_MARKER);
      await this.Revocation.revoke(id, ctx, opts.actor);
    }
    const actor = opts.cause === 'admin' ? opts.actor : undefined;
    // No password.expire event type exists.
    await this.audit(ctx, { type: 'password.change', outcome: 'success', identity: id, ...(actor ? { actor } : {}), data: { cause: opts.cause, expired: true } });

    if (opts.cause === 'aged' || opts.sendReset === true) {
      await this.mailResetAfterExpiry(id);
    }
  }

  /**
   * The expiry already holds, and the owner can still ask for a reset, so a mail failure is logged and not thrown. An identity
   * that could not redeem a reset gets none.
   */
  protected async mailResetAfterExpiry(id: IdentityRef): Promise<void> {
    try {
      if (eligible(await this.Identities.status(id))) {
        await this.Mails.request(id, 'reset', this.ResetTtlSeconds);
      }
    } catch (err) {
      this.Log.warn({ identityType: id.type, identityId: id.id, errorName: errorClassOf(err) }, 'The reset mail after the password expiry of ${identityType} ${identityId} failed: ${errorName}');
    }
  }

  /**
   * The stored hash `password` matches, or null. One argon2 verify on every path, like the login strategy: the fixed login bound,
   * then the stored hash or the dummy.
   */
  protected async verifiedHash(id: IdentityRef, password: string): Promise<string | null> {
    if (!isLoginLength(password)) {
      await this.Hasher.verify(null, '');
      return null;
    }
    const stored = await this.Passwords.get(id);
    return (await this.Hasher.verify(stored, password)) ? stored : null;
  }

  /** With `expected`, writes only over that stored hash and answers whether it wrote; without it, writes unconditionally. */
  protected async storePassword(id: IdentityRef, password: string, expected?: string): Promise<boolean> {
    return this.Passwords.set(id, await this.Hasher.hash(password), expected);
  }

  protected async audit(ctx: AuthnContext, e: AuthnEventBody): Promise<void> {
    await this.Audit.publishIn(ctx, e);
  }

  protected get ipv6Prefix(): number {
    return ipv6PrefixOf(this.ThrottleIpv6Prefix, this.HttpIpv6Prefix);
  }
}
