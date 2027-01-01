import { settleWithin, TaskTracker } from '@spinajs/util';
import { sha256 } from '@spinajs/util/crypto';
import { Autoinject, Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import './register-schema.js';
import { AuthnAudit } from '@spinajs/authn/audit';
import type { AuthnEventBody } from '@spinajs/authn/audit';
import { errorClassOf, InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { isValidField, loginField, secretField } from '@spinajs/authn/schemas';
import { Log, Logger } from '@spinajs/log-common';
import { Hooks } from '@spinajs/hooks';
import { hookRefusalOf, runHookedAction } from '@spinajs/authn/hooks';
import { AuthnThrottle, IdentityAddressChange, IdentityAddressVerifier, IdentityStore, PasswordCredentialStore, PasswordService, SecretStore, SessionIssuer, TokenService, identityThrottleKeys, ipKey, ipv6PrefixOf, sameRef } from '@spinajs/authn/contracts';
import type {
  AddressVerificationRequestResult,
  AddressVerificationResult,
  AuthnContext,
  CodeRequestResult,
  IdentityRef,
  IdentityStatus,
  InviteLink,
  PasswordChangeResult,
  PasswordExpiry,
  PasswordPolicy,
  PasswordPolicyContext,
  PasswordResetRequestResult,
  PasswordResetResult,
  PasswordSetResult,
  PasswordViolation,
  PrincipalRef,
  SessionHandle,
  ThrottleKey,
} from '@spinajs/authn/contracts';

import type { PasswordChangeOutput, PasswordResetOutput } from './hooks.js';
import { EMAIL_CODE_PURPOSE, EmailCodes } from './email-code/codes.js';
import { throwaway } from './throwaway.js';
import { EXPIRED_PASSWORD_MARKER, PasswordHasher } from './hasher.js';
import { PasswordMailer } from './mailer.js';
import type { PasswordMail } from './mailer.js';
import { AuthnMailDispatcher } from './mail/contracts.js';
import type { AuthnMailPurpose, AuthnMailRequest } from './mail/contracts.js';
import { InlineAuthnMailDispatcher } from './mail/inline.js';
import { isLoginLength, LocalPasswordPolicy } from './policy.js';
import { normalizeLogin } from './strategy.js';

const INVALID = { status: 'invalid' } as const;

/** How long a shutdown waits for the mails on their way. */
const DISPOSE_TIMEOUT_MS = 10_000;

/** D11, D12: exists, not deleted, not banned, and active or invite-pending. */
const eligible = (s: IdentityStatus) => s.exists && !s.deleted && !s.banned && (s.active || s.invitePending === true);

/** Its own account key: a verify request must not use up the reset request of the same account. */
const verifyKey = (id: IdentityRef): ThrottleKey => ({ kind: 'account', value: `verify:${id.type}:${id.id}` });

/** Its own account key: an email change request must not use up the reset or verify request of the same account. */
const emailChangeKey = (id: IdentityRef): ThrottleKey => ({ kind: 'account', value: `email-change:${id.type}:${id.id}` });

/** Bound to the address, so a link mailed for one pending address never confirms a later one. Fits DbSecretStore's 32 characters. */
const emailChangePurpose = (address: string): string => `email-change:${sha256(address).slice(0, 16)}`;

/** The SecretStore purpose of the secret a mail of `purpose` to `address` holds. */
const secretPurpose = (purpose: AuthnMailPurpose, address: string): string => (purpose === 'code' ? EMAIL_CODE_PURPOSE : purpose === 'email-change' ? emailChangePurpose(address) : purpose);

/** POST /auth/verify redeems both, so both carry their identity (`verifySecretOf`). */
const redeemedByVerify = (purpose: AuthnMailPurpose): boolean => purpose === 'verify' || purpose === 'email-change';

/** A code goes to an active identity whose address the store does not report unverified: whoever owns the mailbox can use it. */
const codeRefusal = (s: IdentityStatus): string | null => (!s.exists || s.deleted || s.banned || !s.active ? 'status' : s.addressVerified === false ? 'unverified_address' : null);

/**
 * POST /auth/verify takes the secret alone, and a SecretStore redeems per identity, so the mailed secret carries its
 * identity: `base64url(JSON [type, id]).raw`. The identity part is no secret; the raw part is.
 */
function verifySecretOf(id: IdentityRef, raw: string): string {
  return `${Buffer.from(JSON.stringify([id.type, id.id]), 'utf8').toString('base64url')}.${raw}`;
}

function parseVerifySecret(secret: string): { id: IdentityRef; raw: string } | null {
  const parts = typeof secret === 'string' ? secret.split('.') : [];
  if (parts.length !== 2 || parts[0] === '' || parts[1] === '') {
    return null;
  }
  try {
    const ref: unknown = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    if (Array.isArray(ref) && ref.length === 2 && ref.every((v) => typeof v === 'string' && v !== '')) {
      return { id: { type: ref[0] as string, id: ref[1] as string }, raw: parts[1] };
    }
    return null;
  } catch {
    return null;
  }
}

/** `base` with the `token` and `email` query parameters the redemption page reads; '' when `base` is no absolute URL. */
function linkOf(base: string, secret: string, email: string): string {
  if (!URL.canParse(base)) return '';
  const url = new URL(base);
  url.searchParams.set('token', secret);
  url.searchParams.set('email', email);
  return url.toString();
}

/** What a mail carries: the secret, the page that redeems it and the link made of both. */
type IssuedSecret = Pick<PasswordMail, 'secret' | 'url' | 'link' | 'code'>;

/** Local password flows (A04, A13, A30). */
@Injectable(PasswordService)
export class LocalPasswordService extends PasswordService {
  @Config('authn.throttle.ipv6Prefix')
  protected ThrottleIpv6Prefix: unknown;

  @Config('http.throttle.ipv6Prefix')
  protected HttpIpv6Prefix: unknown;

  @Config('authn.local.reset.revokeTokens')
  protected RevokeTokens: boolean;

  /** Set once authn-token is installed, whether or not this process imports it. */
  @Config('authn.token.generation.service')
  protected InstalledTokenService: unknown;

  @Config('authn.local.reset.ttlSeconds')
  protected ResetTtlSeconds: number;

  @Config('authn.local.reset.url')
  protected ResetUrl: string;

  @Config('authn.local.invite.ttlSeconds')
  protected InviteTtlSeconds: number;

  @Config('authn.local.verify.ttlSeconds')
  protected VerifyTtlSeconds: number;

  @Config('authn.local.verify.url')
  protected VerifyUrl: string;

  @Config('authn.local.emailCode.ttlSeconds')
  protected EmailCodeTtlSeconds: number;

  @Logger('authn-local')
  protected Log: Log;

  @Autoinject(AuthnAudit)
  protected Audit: AuthnAudit;

  @Autoinject(IdentityStore)
  protected Identities: IdentityStore;

  @Autoinject(PasswordCredentialStore)
  protected Passwords: PasswordCredentialStore;

  @Autoinject(SessionIssuer, { optional: true })
  protected Sessions: SessionIssuer | undefined;

  @Autoinject(AuthnThrottle)
  protected Throttle: AuthnThrottle;

  @Autoinject(PasswordHasher)
  protected Hasher: PasswordHasher;

  @Autoinject(LocalPasswordPolicy)
  protected Policy: LocalPasswordPolicy;

  @Autoinject(SecretStore, { optional: true })
  protected Secrets: SecretStore | undefined;

  @Autoinject(EmailCodes)
  protected Codes: EmailCodes;

  @Autoinject(PasswordMailer, { optional: true })
  protected Mailer: PasswordMailer | undefined;

  @Autoinject(TokenService, { optional: true })
  protected Tokens: TokenService | undefined;

  @Autoinject(IdentityAddressVerifier, { optional: true })
  protected Verifier: IdentityAddressVerifier | undefined;

  @Autoinject(IdentityAddressChange, { optional: true })
  protected AddressChange: IdentityAddressChange | undefined;

  @Autoinject(Hooks)
  protected Hooks: Hooks;

  /** `@spinajs/users` registers one per `authn.local.mail.delivery`; none: inline. */
  @Autoinject(AuthnMailDispatcher, { optional: true })
  protected Dispatcher: AuthnMailDispatcher | undefined;

  protected readonly Work = new TaskTracker((err) => this.Log.warn({ errorName: errorClassOf(err) }, 'Deferred authn-local work failed: ${errorName}'));

  private _dispatcher?: AuthnMailDispatcher;

  /** Resolves once the deferred reset lookups and every mail dispatched so far are done (tests, shutdown). */
  public async drain(): Promise<void> {
    await this.Work.drain();
    await this.dispatcher().drain();
  }

  public async dispose(): Promise<void> {
    const { status } = await settleWithin(this.drain(), DISPOSE_TIMEOUT_MS);
    if (status !== 'fulfilled') {
      this.Log.warn({ status }, 'The password service stopped before its mails were sent (${status}); some may be lost');
    }
    await super.dispose();
  }

  /** D9. Keeps every API and agent token (H32). */
  public async change(id: IdentityRef, oldPassword: string, newPassword: string, session: SessionHandle, ctx: AuthnContext): Promise<PasswordChangeResult> {
    const violations = await this.Policy.check(newPassword, await this.policyContext(id));
    if (violations.length > 0) {
      await this.audit(ctx, { type: 'password.change', outcome: 'failure', identity: id, reason: 'policy' });
      return { status: 'rejected', violations };
    }

    const sessions = this.sessions();
    const restored = await sessions.restore(session.id);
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
      return await runHookedAction(this.Hooks, 'authn.password.change', { id, session, ctx }, () => this.verifyAndChange(id, oldPassword, newPassword, session, ctx, handle), {
        mutable: [],
        output: (r): PasswordChangeOutput => (r.status === 'changed' ? { status: 'changed' } : r),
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
    const sessions = this.sessions();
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
    const violations = await this.Policy.check(newPassword, await this.policyContext(id));
    if (violations.length > 0) {
      return { status: 'rejected', violations };
    }

    const actor = opts?.actor ? { actor: opts.actor } : {};
    try {
      return await runHookedAction(this.Hooks, 'authn.password.set', { id, ...actor, ctx }, () => this.setNow(id, newPassword, ctx, opts?.actor, opts?.newIdentity), { mutable: [] });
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
    if (!newIdentity) this.assertRevocable();
    await this.storePassword(id, newPassword);
    if (!newIdentity) {
      await this.sessions().revokeAll(id, { includeImpersonations: true });
      await this.revokeTokensOf(id, ctx, actor);
    }

    await this.audit(ctx, { type: 'password.change', outcome: 'success', identity: id, ...(actor ? { actor } : {}), data: { cause: 'set' } });
    return { status: 'set' };
  }

  public check(password: string, ctx?: PasswordPolicyContext): Promise<readonly PasswordViolation[]> {
    return this.Policy.check(password, ctx);
  }

  public policy(): PasswordPolicy {
    return this.Policy.policy();
  }

  /**
   * D11. Counts first; then the lookup, issue, mail and audit run as deferred work, so the answer and its timing are the same for
   * known and unknown logins (A11, SR-04).
   */
  public async requestReset(login: string, ctx: AuthnContext): Promise<PasswordResetRequestResult> {
    // No account has such a login: the answer of an unknown one, without a throttle key or a lookup.
    if (!isValidField(loginField, login)) {
      return { status: 'accepted' };
    }
    const keys: ThrottleKey[] = [{ kind: 'account', value: normalizeLogin(login) }, this.resetIpKey(ctx)];
    const gate = await this.Throttle.attempt(keys, 'reset', ctx);
    if (!gate.allowed) {
      await this.audit(ctx, { type: 'throttle.block', outcome: 'failure', reason: 'throttled', data: { flow: 'reset' } });
      return { status: 'throttled', retryAfterSeconds: gate.retryAfterSeconds };
    }

    try {
      return await runHookedAction(
        this.Hooks,
        'authn.password.reset.request',
        { login, ctx },
        async () => {
          this.Work.defer(() => this.sendReset(login, ctx));
          return { status: 'accepted' } as const;
        },
        { mutable: [] },
      );
    } catch (err) {
      const refusal = hookRefusalOf(err, 'authn.password.reset.request');
      if (!refusal) throw err;
      await this.audit(ctx, { type: 'password.reset.request', outcome: 'failure', reason: refusal.reason });
      // The answer of any other login: only the audit tells.
      return { status: 'accepted' };
    }
  }

  /** D12. Every refusal answers `invalid`; the reason goes to audit only (SR-17). */
  public async redeemReset(login: string, secret: string, newPassword: string, ctx: AuthnContext): Promise<PasswordResetResult> {
    const gate = await this.Throttle.attempt([this.resetIpKey(ctx)], 'reset', ctx);
    if (!gate.allowed) {
      await this.audit(ctx, { type: 'throttle.block', outcome: 'failure', reason: 'throttled', data: { flow: 'reset' } });
      return { status: 'throttled', retryAfterSeconds: gate.retryAfterSeconds };
    }

    // Before the lookup and the redeems: a refusal tells nothing about the login and spends no secret.
    const redeemed: { id?: IdentityRef; address?: string } = {};
    try {
      return await runHookedAction(this.Hooks, 'authn.password.reset.redeem', { login, ctx }, () => this.redeemNow(login, secret, newPassword, ctx, redeemed), {
        mutable: [],
        output: (r): PasswordResetOutput => (r.status === 'reset' ? { ...r, id: redeemed.id as IdentityRef, ...(redeemed.address ? { address: redeemed.address } : {}) } : r),
      });
    } catch (err) {
      const refusal = hookRefusalOf(err, 'authn.password.reset.redeem');
      if (!refusal) throw err;
      await this.audit(ctx, { type: 'password.reset', outcome: 'failure', reason: refusal.reason });
      return { status: 'refused', code: refusal.code };
    }
  }

  /** `redeemed` gets the identity whose password the redeem set and the address read before it, for the after hooks. */
  protected async redeemNow(login: string, secret: string, newPassword: string, ctx: AuthnContext, redeemed?: { id?: IdentityRef; address?: string }): Promise<PasswordResetResult> {
    // Before the lookup and the redeems, so it tells nothing about the login and spends no secret.
    this.assertRevocable();
    const secrets = this.secrets();
    const id = await this.Identities.findByLogin(login);
    const status = await this.Identities.status(id ?? throwaway());
    const target = id && eligible(status) ? id : null;
    const pending = target !== null && status.invitePending === true;

    // After the lookup, so the similarity rule sees the account's identifiers; before the redeems, so a violation does not
    // use up the secret. A refused account shows the rule a throwaway ref, as an unknown login does.
    const shown = await this.policyContext(target ?? throwaway(), login);
    const violations = await this.Policy.check(newPassword, shown);
    if (violations.length > 0) {
      return { status: 'rejected', violations };
    }

    // Always two redeems, on throwaway refs where no real one is due: otherwise the time tells a pending invite from a missing
    // login (A02).
    const asReset = await secrets.redeem(target ?? throwaway(), 'reset', secret);
    const asInvite = await secrets.redeem(!asReset && pending ? target : throwaway(), 'invite', secret);

    if (!target) {
      await this.audit(ctx, { type: 'password.reset', outcome: 'failure', ...(id ? { identity: id } : {}), reason: id ? 'status' : 'unknown_login' });
      return INVALID;
    }
    if (!asReset && !asInvite) {
      await this.audit(ctx, { type: 'password.reset', outcome: 'failure', identity: target, reason: 'secret' });
      return INVALID;
    }
    const purpose = asReset ? 'reset' : 'invite';

    await this.storePassword(target, newPassword);
    if (redeemed) Object.assign(redeemed, { id: target, address: shown.email });
    await this.sessions().revokeAll(target, { includeImpersonations: true });
    await this.revokeTokensOf(target, ctx);

    if (purpose === 'reset') {
      await this.audit(ctx, { type: 'password.reset', outcome: 'success', identity: target });
    }
    // users activates an invited identity on invite.redeem, also when the invite expired and a reset link completed it.
    if (pending) {
      await this.audit(ctx, { type: 'invite.redeem', outcome: 'success', identity: target, ...(purpose === 'reset' ? { data: { via: 'reset' } } : {}) });
    }
    return { status: 'reset', purpose };
  }

  /** D13: an admin action, in the call and not throttled. */
  public async invite(id: IdentityRef, ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef }): Promise<void> {
    const actor = opts?.actor ? { actor: opts.actor } : {};
    try {
      await runHookedAction(this.Hooks, 'authn.password.invite', { id, ...actor, ctx }, () => this.inviteNow(id, ctx, opts), { mutable: [] });
    } catch (err) {
      const refusal = hookRefusalOf(err, 'authn.password.invite');
      if (refusal) {
        await this.audit(ctx, { type: 'password.reset.request', outcome: 'failure', identity: id, ...actor, reason: refusal.reason, data: { purpose: 'invite' } });
      }
      throw err;
    }
  }

  protected async inviteNow(id: IdentityRef, ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef }): Promise<void> {
    const sent = await this.dispatchMail(id, 'invite', this.InviteTtlSeconds);
    // No event type exists for issuing an invite; it is recorded as a request of purpose invite.
    await this.audit(ctx, {
      type: 'password.reset.request',
      outcome: sent ? 'success' : 'failure',
      identity: id,
      ...(opts?.actor ? { actor: opts.actor } : {}),
      ...(sent ? {} : { reason: 'no_mailer' }),
      data: { purpose: 'invite' },
    });
  }

  /** An admin action like `invite`, for an account whose owner gets no mail. The mail skips the dispatcher: a queued one could not hold this secret. */
  public async inviteLink(id: IdentityRef, ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef; readonly mail?: boolean }): Promise<InviteLink> {
    const actor = opts?.actor ? { actor: opts.actor } : {};
    const event = { type: 'password.reset.request', identity: id, ...actor } as const;
    const data = { purpose: 'invite', via: 'link' };
    // Before the secret is issued, which voids the link handed out before.
    this.assertInviteLinkUrl();
    const status = await this.Identities.status(id);
    if (!eligible(status) || status.invitePending !== true) {
      await this.audit(ctx, { ...event, outcome: 'failure', reason: 'status', data });
      throw new InvalidArgument('The account does not wait for an invitation', 'id');
    }

    try {
      return await runHookedAction(this.Hooks, 'authn.password.invite', { id, ...actor, ctx }, () => this.inviteLinkNow(id, ctx, opts), { mutable: [], output: () => undefined });
    } catch (err) {
      const refusal = hookRefusalOf(err, 'authn.password.invite');
      if (refusal) {
        await this.audit(ctx, { ...event, outcome: 'failure', reason: refusal.reason, data });
      }
      throw err;
    }
  }

  /** Throws, naming the key, when `inviteLink` has no page to link to. For a caller that writes something before it asks for the link. */
  public assertInviteLinkUrl(): void {
    if (!URL.canParse(this.ResetUrl)) {
      throw new InvalidOperation('An invitation link needs authn.local.reset.url: the absolute URL of the page that sets the password');
    }
  }

  protected async inviteLinkNow(id: IdentityRef, ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef; readonly mail?: boolean }): Promise<InviteLink> {
    const ttlSeconds = this.InviteTtlSeconds;
    const to = await this.recipient(id, 'invite');
    if (!to.email) {
      throw new InvalidArgument('The account has no email address, which an invitation link names', 'id');
    }
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    const issued = await this.issueTo(id, 'invite', ttlSeconds, to.email);
    if (!issued) {
      throw new InvalidOperation('The address of the account changed while its invitation link was made; ask for the link again');
    }
    const mailed = opts?.mail === true && (await this.mailInviteLink({ identity: id, purpose: 'invite', to, ...issued, ttlSeconds }));
    await this.audit(ctx, { type: 'password.reset.request', outcome: 'success', identity: id, ...(opts?.actor ? { actor: opts.actor } : {}), data: { purpose: 'invite', via: 'link', mailed } });
    return { url: issued.link, expiresAt, mailed };
  }

  /** The caller holds the link already, so a mail failure is logged and not thrown. */
  protected async mailInviteLink(mail: PasswordMail): Promise<boolean> {
    if (!this.Mailer) {
      this.warnNoMailer(mail.identity, mail.purpose);
      return false;
    }
    try {
      await this.Mailer.send(mail);
      return true;
    } catch (err) {
      this.Log.warn({ identityType: mail.identity.type, identityId: mail.identity.id, errorName: errorClassOf(err) }, 'The invite mail for ${identityType} ${identityId} was not sent: ${errorName}');
      return false;
    }
  }

  /** Counts first; an identity that cannot verify or is verified already gets no mail and the same answer. */
  public async requestVerification(id: IdentityRef, ctx: AuthnContext): Promise<AddressVerificationRequestResult> {
    const gate = await this.Throttle.attempt([verifyKey(id)], 'reset', ctx);
    if (!gate.allowed) {
      await this.audit(ctx, { type: 'throttle.block', outcome: 'failure', identity: id, reason: 'throttled', data: { flow: 'verify' } });
      return { status: 'throttled', retryAfterSeconds: gate.retryAfterSeconds };
    }

    try {
      return await runHookedAction(this.Hooks, 'authn.address.verify.request', { id, ctx }, () => this.requestVerificationNow(id, ctx), { mutable: [] });
    } catch (err) {
      const refusal = hookRefusalOf(err, 'authn.address.verify.request');
      if (!refusal) throw err;
      await this.audit(ctx, { type: 'address.verify.request', outcome: 'failure', identity: id, reason: refusal.reason });
      return { status: 'accepted' };
    }
  }

  protected async requestVerificationNow(id: IdentityRef, ctx: AuthnContext): Promise<AddressVerificationRequestResult> {
    const status = await this.Identities.status(id);
    const refused = !eligible(status) ? 'status' : status.addressVerified === true ? 'verified' : null;
    if (refused) {
      await this.audit(ctx, { type: 'address.verify.request', outcome: 'failure', identity: id, reason: refused });
      return { status: 'accepted' };
    }
    const sent = await this.dispatchMail(id, 'verify', this.VerifyTtlSeconds);
    await this.audit(ctx, { type: 'address.verify.request', outcome: sent ? 'success' : 'failure', identity: id, ...(sent ? {} : { reason: 'no_mailer' }) });
    return { status: 'accepted' };
  }

  /**
   * Counts first; an identity that cannot verify or has nothing pending gets no mail and the same answer. No action hook runs:
   * the action that keeps the address pending has its own (`users.email.change`).
   */
  public async requestAddressChange(id: IdentityRef, ctx: AuthnContext): Promise<AddressVerificationRequestResult> {
    const change = this.addressChange();
    const gate = await this.Throttle.attempt([emailChangeKey(id)], 'reset', ctx);
    if (!gate.allowed) {
      await this.audit(ctx, { type: 'throttle.block', outcome: 'failure', identity: id, reason: 'throttled', data: { flow: 'email-change' } });
      return { status: 'throttled', retryAfterSeconds: gate.retryAfterSeconds };
    }
    const data = { via: 'email-change' };
    const status = await this.Identities.status(id);
    const refused = !eligible(status) ? 'status' : (await change.pending(id)) === null ? 'no_pending' : null;
    if (refused) {
      await this.audit(ctx, { type: 'address.verify.request', outcome: 'failure', identity: id, reason: refused, data });
      return { status: 'accepted' };
    }
    const sent = await this.dispatchMail(id, 'email-change', this.VerifyTtlSeconds);
    await this.audit(ctx, { type: 'address.verify.request', outcome: sent ? 'success' : 'failure', identity: id, ...(sent ? {} : { reason: 'no_mailer' }), data });
    return { status: 'accepted' };
  }

  /**
   * Counts first; then the lookup, issue, mail and audit run as deferred work, so the answer and its timing are the same for
   * known and unknown logins (SR-04).
   */
  public async requestCode(login: string, ctx: AuthnContext): Promise<CodeRequestResult> {
    if (!isValidField(loginField, login)) {
      return { status: 'accepted' };
    }
    const keys: ThrottleKey[] = [{ kind: 'account', value: `code:${normalizeLogin(login)}` }, this.resetIpKey(ctx)];
    const gate = await this.Throttle.attempt(keys, 'reset', ctx);
    if (!gate.allowed) {
      await this.audit(ctx, { type: 'throttle.block', outcome: 'failure', reason: 'throttled', data: { flow: 'code' } });
      return { status: 'throttled', retryAfterSeconds: gate.retryAfterSeconds };
    }

    this.Work.defer(() => this.sendLoginCode(login, ctx));
    return { status: 'accepted' };
  }

  /**
   * Counts first, with the wrong codes, on the account alone: a request nobody answers must not slow down the others behind
   * its address. An identity that cannot get a code gets no mail and the same answer.
   */
  public async challengeCode(id: IdentityRef, ctx: AuthnContext): Promise<CodeRequestResult> {
    const gate = await this.Throttle.attempt([{ kind: 'account', value: id.id }], 'mfa', ctx);
    if (!gate.allowed) {
      await this.audit(ctx, { type: 'throttle.block', outcome: 'failure', identity: id, reason: 'throttled', data: { flow: 'code' } });
      return { status: 'throttled', retryAfterSeconds: gate.retryAfterSeconds };
    }
    await this.sendCode(id, ctx, 'mfa');
    return { status: 'accepted' };
  }

  /** Every refusal answers `invalid`; the reason goes to audit only. */
  public async redeemVerification(secret: string, ctx: AuthnContext): Promise<AddressVerificationResult> {
    const verifier = this.AddressChange ? this.Verifier : this.verifier();
    const gate = await this.Throttle.attempt([this.resetIpKey(ctx)], 'reset', ctx);
    if (!gate.allowed) {
      await this.audit(ctx, { type: 'throttle.block', outcome: 'failure', reason: 'throttled', data: { flow: 'verify' } });
      return { status: 'throttled', retryAfterSeconds: gate.retryAfterSeconds };
    }
    if (!isValidField(secretField, secret)) return this.malformedVerification(ctx);
    // Before the secret is read: a refusal spends no secret.
    try {
      return await runHookedAction(this.Hooks, 'authn.address.verify', { ctx }, () => this.redeemVerificationNow(secret, ctx, verifier), { mutable: [] });
    } catch (err) {
      const refusal = hookRefusalOf(err, 'authn.address.verify');
      if (!refusal) throw err;
      await this.audit(ctx, { type: 'address.verify', outcome: 'failure', reason: refusal.reason });
      return INVALID;
    }
  }

  /** Two throwaway redeems, as many as a well-formed secret costs, so the time does not tell a malformed one apart. */
  protected async malformedVerification(ctx: AuthnContext): Promise<AddressVerificationResult> {
    const secrets = this.secrets();
    await secrets.redeem(throwaway(), 'verify', '');
    await secrets.redeem(throwaway(), emailChangePurpose(''), '');
    await this.audit(ctx, { type: 'address.verify', outcome: 'failure', reason: 'malformed' });
    return INVALID;
  }

  protected async redeemVerificationNow(secret: string, ctx: AuthnContext, verifier: IdentityAddressVerifier | undefined): Promise<AddressVerificationResult> {
    const parsed = parseVerifySecret(secret);
    if (!parsed) return this.malformedVerification(ctx);
    const status = await this.Identities.status(parsed.id);
    const target = eligible(status) ? parsed.id : null;
    // Read before the redeem and compared again when the mark is written: an address the identity moves to meanwhile stays unproven.
    const { email } = await this.Identities.display(target ?? throwaway());
    const redeemed = await this.redeemVerifyOrChange(target, verifier !== undefined, parsed.raw);

    if (target && redeemed && redeemed !== 'verify') return this.confirmAddressChange(target, redeemed.pending, ctx);
    if (!target || !verifier || !redeemed || !email) {
      const reason = !status.exists ? 'unknown_identity' : !target ? 'status' : !redeemed ? 'secret' : 'no_address';
      await this.audit(ctx, { type: 'address.verify', outcome: 'failure', ...(status.exists ? { identity: parsed.id } : {}), reason });
      return INVALID;
    }
    await verifier.markVerified(target, ctx.now, email);
    await this.audit(ctx, { type: 'address.verify', outcome: 'success', identity: target });
    return { status: 'verified' };
  }

  /**
   * What `raw` proves for `target`: its address, its pending address, or null. Always two redeems, on throwaway refs where no
   * real one is due: otherwise the time tells a forged identity part, or the two kinds of secret, apart.
   */
  protected async redeemVerifyOrChange(target: IdentityRef | null, verifies: boolean, raw: string): Promise<'verify' | { readonly pending: string } | null> {
    const secrets = this.secrets();
    const pending = await this.pendingAddress(target ?? throwaway());
    const asVerify = await secrets.redeem(target && verifies ? target : throwaway(), 'verify', raw);
    const asChange = await secrets.redeem(target && pending !== null && !asVerify ? target : throwaway(), emailChangePurpose(pending ?? ''), raw);
    if (asVerify) return 'verify';
    return asChange && pending !== null ? { pending } : null;
  }

  /** A refusal of the store answers as a wrong secret does. */
  protected async confirmAddressChange(id: IdentityRef, address: string, ctx: AuthnContext): Promise<AddressVerificationResult> {
    const moved = await this.addressChange().confirm(id, address, ctx.now);
    await this.audit(ctx, { type: 'address.verify', outcome: moved ? 'success' : 'failure', identity: id, ...(moved ? {} : { reason: 'change_refused' }), data: { via: 'email-change' } });
    return moved ? { status: 'verified' } : INVALID;
  }

  /** Dispatched without a secret: the mail points at the reset page. An identity that cannot sign in gets none. */
  public async notifyAccountExists(id: IdentityRef, _ctx: AuthnContext): Promise<void> {
    if (eligible(await this.Identities.status(id))) {
      await this.dispatchMail(id, 'account-exists', this.ResetTtlSeconds);
    }
  }

  /** D15. `admin` revokes tokens under reset.revokeTokens and mails only with `sendReset`; `aged` keeps tokens (H32) and mails. */
  public async expire(id: IdentityRef, opts: PasswordExpiry, ctx: AuthnContext): Promise<void> {
    try {
      // An aged password expires whatever a hook says.
      await runHookedAction(this.Hooks, 'authn.password.expire', { id, opts, ctx }, () => this.expireNow(id, opts, ctx), { mutable: [], refusable: opts.cause !== 'aged' });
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
    const sessions = this.sessions();
    // The job skips marked identities, so for `aged` the marker goes after the revoke: a failed revoke leaves the identity
    // unmarked for the next run. An admin sees the error and retries, so there the password dies first.
    if (opts.cause === 'aged') {
      await sessions.revokeAll(id, { includeImpersonations: true });
      await this.Passwords.set(id, EXPIRED_PASSWORD_MARKER);
    } else {
      this.assertRevocable();
      await this.Passwords.set(id, EXPIRED_PASSWORD_MARKER);
      await sessions.revokeAll(id, { includeImpersonations: true });
      await this.revokeTokensOf(id, ctx, opts.actor);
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
        await this.dispatchMail(id, 'reset', this.ResetTtlSeconds);
      }
    } catch (err) {
      this.Log.warn({ identityType: id.type, identityId: id.id, errorName: (err as Error)?.name ?? typeof err }, 'The reset mail after the password expiry of ${identityType} ${identityId} failed: ${errorName}');
    }
  }

  protected async sendReset(login: string, ctx: AuthnContext): Promise<void> {
    const id = await this.Identities.findByLogin(login);
    if (!id) {
      await this.audit(ctx, { type: 'password.reset.request', outcome: 'failure', reason: 'unknown_login' });
      return;
    }
    if (!eligible(await this.Identities.status(id))) {
      await this.audit(ctx, { type: 'password.reset.request', outcome: 'failure', identity: id, reason: 'status' });
      return;
    }
    const sent = await this.dispatchMail(id, 'reset', this.ResetTtlSeconds);
    await this.audit(ctx, { type: 'password.reset.request', outcome: sent ? 'success' : 'failure', identity: id, ...(sent ? {} : { reason: 'no_mailer' }) });
  }

  protected async sendLoginCode(login: string, ctx: AuthnContext): Promise<void> {
    const id = await this.Identities.findByLogin(login);
    if (!id) {
      await this.audit(ctx, { type: 'code.request', outcome: 'failure', reason: 'unknown_login', data: { via: 'login' } });
      return;
    }
    await this.sendCode(id, ctx, 'login');
  }

  protected async sendCode(id: IdentityRef, ctx: AuthnContext, via: 'login' | 'mfa'): Promise<void> {
    const refused = codeRefusal(await this.Identities.status(id));
    if (refused) {
      await this.audit(ctx, { type: 'code.request', outcome: 'failure', identity: id, reason: refused, data: { via } });
      return;
    }
    const sent = await this.dispatchMail(id, 'code', this.EmailCodeTtlSeconds);
    await this.audit(ctx, { type: 'code.request', outcome: sent ? 'success' : 'failure', identity: id, ...(sent ? {} : { reason: 'no_mailer' }), data: { via } });
  }

  /** Hands the request on without a secret (SR-09): `deliver` issues it. Without a mailer nothing is dispatched. */
  protected async dispatchMail(id: IdentityRef, purpose: AuthnMailPurpose, ttlSeconds: number): Promise<boolean> {
    if (!this.Mailer) {
      this.warnNoMailer(id, purpose);
      return false;
    }
    // The real clock, not ctx.now: deliver() measures the age of the request against it.
    await this.dispatcher().dispatch({ identity: id, purpose, ttlSeconds, requestedAt: new Date() });
    return true;
  }

  protected warnNoMailer(id: IdentityRef, purpose: AuthnMailPurpose): void {
    this.Log.warn({ purpose, identityType: id.type, identityId: id.id }, 'No PasswordMailer is registered: the ${purpose} mail for ${identityType} ${identityId} was not sent');
  }

  /**
   * Issues the secret, resolves the address and sends through the PasswordMailer at once. False when there is no mailer, no
   * address, the address changed meanwhile, or the request is older than its ttl.
   */
  public async deliver(request: AuthnMailRequest): Promise<boolean> {
    const { identity: id, purpose, ttlSeconds } = request;
    const log = { purpose, identityType: id.type, identityId: id.id };
    const requestedAt = request.requestedAt.getTime();
    // A link issued now would already be past the lifetime the request asked for.
    if (!Number.isFinite(requestedAt) || Date.now() > requestedAt + ttlSeconds * 1000) {
      this.Log.warn(log, 'The ${purpose} mail for ${identityType} ${identityId} was requested longer ago than its lifetime and is dropped');
      return false;
    }
    if (!this.Mailer) {
      this.warnNoMailer(id, purpose);
      return false;
    }
    const to = await this.recipient(id, purpose);
    if (!to.email) {
      this.Log.warn(log, 'The ${purpose} mail for ${identityType} ${identityId} was not sent: the identity has no email address');
      return false;
    }
    const issued = await this.issueTo(id, purpose, ttlSeconds, to.email);
    if (!issued) {
      this.Log.warn(log, 'The ${purpose} mail for ${identityType} ${identityId} is dropped: the address changed while it was prepared');
      return false;
    }
    await this.Mailer.send({ identity: id, purpose, to, ...issued, ttlSeconds, ...(request.lang ? { lang: request.lang } : {}) });
    return true;
  }

  /** `issueFor`, or null when the address changed meanwhile: that voids only the secrets issued before the change, and this one may be later. */
  protected async issueTo(id: IdentityRef, purpose: AuthnMailPurpose, ttlSeconds: number, address: string): Promise<IssuedSecret | null> {
    const issued = await this.issueFor(id, purpose, ttlSeconds, address);
    if (issued.secret && (await this.recipient(id, purpose)).email !== address) {
      await this.spend(id, purpose, issued.secret, address);
      return null;
    }
    return issued;
  }

  /** Redeems a secret nobody was mailed. Issuing another would void it too, but also a newer one, mailed to the new address. */
  protected async spend(id: IdentityRef, purpose: AuthnMailPurpose, secret: string, address: string): Promise<void> {
    const raw = redeemedByVerify(purpose) ? (parseVerifySecret(secret)?.raw ?? '') : secret;
    await this.secrets().redeem(id, secretPurpose(purpose, address), raw);
  }

  /** What the store shows for `id`; an email-change mail goes to the pending address, or nowhere when nothing is pending any more. */
  protected async recipient(id: IdentityRef, purpose: AuthnMailPurpose): Promise<{ email?: string; name?: string }> {
    const shown = await this.Identities.display(id);
    if (purpose !== 'email-change') return shown;
    const email = await this.pendingAddress(id);
    return { ...(email ? { email } : {}), ...(shown.name ? { name: shown.name } : {}) };
  }

  /** The secret to mail for `purpose` with the page that redeems it; a code has no page, an account-exists mail no secret. */
  protected async issueFor(id: IdentityRef, purpose: AuthnMailPurpose, ttlSeconds: number, address: string): Promise<IssuedSecret> {
    if (purpose === 'code') {
      const code = await this.Codes.issue(id, ttlSeconds);
      return { secret: code, code, url: '', link: '' };
    }
    if (purpose === 'account-exists') return { secret: '', url: this.ResetUrl, link: this.ResetUrl };
    const raw = await this.secrets().issue(id, secretPurpose(purpose, address), ttlSeconds);
    const { secret, url } = redeemedByVerify(purpose) ? { secret: verifySecretOf(id, raw), url: this.VerifyUrl } : { secret: raw, url: this.ResetUrl };
    return { secret, url, link: linkOf(url, secret, address) };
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

  /** What the similarity rule compares a new password with: `login` as typed, and what the store shows for `id`. */
  protected async policyContext(id: IdentityRef, login?: string): Promise<PasswordPolicyContext> {
    const shown = await this.Identities.display(id);
    return { ...(login !== undefined ? { login } : {}), ...(shown.email ? { email: shown.email } : {}), ...(shown.name ? { name: shown.name } : {}) };
  }

  /** With `expected`, writes only over that stored hash and answers whether it wrote; without it, writes unconditionally. */
  protected async storePassword(id: IdentityRef, password: string, expected?: string): Promise<boolean> {
    return this.Passwords.set(id, await this.Hasher.hash(password), expected);
  }

  /** Called before a password is stored: a process that cannot end the sessions and tokens changes nothing. */
  protected assertRevocable(): void {
    this.sessions();
    if (this.RevokeTokens) this.tokens();
  }

  protected async revokeTokensOf(id: IdentityRef, ctx: AuthnContext, actor?: PrincipalRef): Promise<void> {
    if (this.RevokeTokens) {
      await this.tokens()?.revokeAllFor(id, ctx, actor ? { actor } : undefined);
    }
  }

  protected async audit(ctx: AuthnContext, e: AuthnEventBody): Promise<void> {
    await this.Audit.publishIn(ctx, e);
  }

  protected dispatcher(): AuthnMailDispatcher {
    return (this._dispatcher ??= this.Dispatcher ?? new InlineAuthnMailDispatcher((r) => this.deliver(r), this.Log));
  }

  protected addressChange(): IdentityAddressChange {
    if (!this.AddressChange) {
      throw new InvalidOperation('An email change needs an IdentityAddressChange, and none is registered');
    }
    return this.AddressChange;
  }

  protected async pendingAddress(id: IdentityRef): Promise<string | null> {
    return (await this.AddressChange?.pending(id)) ?? null;
  }

  protected verifier(): IdentityAddressVerifier {
    if (!this.Verifier) {
      throw new InvalidOperation('Address verification needs an IdentityAddressVerifier, and none is registered');
    }
    return this.Verifier;
  }

  protected secrets(): SecretStore {
    if (!this.Secrets) {
      throw new InvalidOperation('The reset and invite flows need a SecretStore, and none is registered');
    }
    return this.Secrets;
  }

  protected sessions(): SessionIssuer {
    if (!this.Sessions) {
      throw new InvalidOperation('The sessions of the identity cannot be ended: no SessionIssuer is registered. Import @spinajs/authn-session; for a command, in a module that system.cli.imports lists');
    }
    return this.Sessions;
  }

  protected get ipv6Prefix(): number {
    return ipv6PrefixOf(this.ThrottleIpv6Prefix, this.HttpIpv6Prefix);
  }

  /**
   * The reset flow's ip key. Callers without `ctx.ip` share one bucket rather than going unthrottled, so one caller's requests can
   * throttle every other caller that also omits it: HTTP callers must pass the trusted-proxy ip.
   */
  protected resetIpKey(ctx: AuthnContext): ThrottleKey {
    return ipKey(ctx, this.ipv6Prefix) ?? { kind: 'ip', value: 'unknown' };
  }

  protected tokens(): TokenService | undefined {
    if (!this.Tokens && this.InstalledTokenService) {
      throw new InvalidOperation('The tokens of the identity cannot be ended: @spinajs/authn-token is installed but not imported. Import it; for a command, in a module that system.cli.imports lists. To keep tokens, set authn.local.reset.revokeTokens to false');
    }
    return this.Tokens;
  }
}
