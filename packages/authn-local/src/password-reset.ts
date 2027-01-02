import { Autoinject, Injectable, PerChildInstance } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import './register-schema.js';
import { AuthnAudit } from '@spinajs/authn/audit';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { isValidField, loginField } from '@spinajs/authn/schemas';
import { Hooks } from '@spinajs/hooks';
import { hookRefusalOf } from '@spinajs/authn/hooks';
import { AuthnThrottle, IdentityStore, PasswordCredentialStore, SecretStore, ipv6PrefixOf } from '@spinajs/authn/contracts';
import type { AuthnContext, IdentityRef, InviteLink, MailRequestResult, PasswordResetResult, PrincipalRef, ThrottleKey } from '@spinajs/authn/contracts';

import type { PasswordResetOutput } from './hooks.js';
import { throwaway } from './throwaway.js';
import { eligible } from './eligible.js';
import { PasswordHasher } from './hasher.js';
import { identifiersOf } from './identifiers.js';
import { AuthnMailDelivery } from './mail/delivery.js';
import { AuthnMailRequests } from './mail/requests.js';
import { LocalPasswordPolicy } from './policy.js';
import { CredentialRevocation } from './revocation.js';
import { normalizeLogin } from './strategy.js';
import { resetIpKey } from './throttle-keys.js';

const INVALID = { status: 'invalid' } as const;

/** Resets and invitations. `LocalPasswordService` passes its calls on. */
@Injectable()
@PerChildInstance()
export class LocalPasswordResetService {
  @Config('authn.throttle.ipv6Prefix')
  protected ThrottleIpv6Prefix: unknown;

  @Config('http.throttle.ipv6Prefix')
  protected HttpIpv6Prefix: unknown;

  @Config('authn.local.reset.ttlSeconds')
  protected ResetTtlSeconds: number;

  @Config('authn.local.reset.url')
  protected ResetUrl: string;

  @Config('authn.local.invite.ttlSeconds')
  protected InviteTtlSeconds: number;

  // Before the mails: the container disposes in reverse, and the deferred lookups still publish.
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

  @Autoinject(SecretStore, { optional: true })
  protected Secrets: SecretStore | undefined;

  @Autoinject(Hooks)
  protected Hooks: Hooks;

  @Autoinject(AuthnMailDelivery)
  protected Delivery: AuthnMailDelivery;

  @Autoinject(AuthnMailRequests)
  protected Mails: AuthnMailRequests;

  /**
   * Counts first; then the lookup, issue, mail and audit run as deferred work, so the answer and its timing are the same for
   * known and unknown logins.
   */
  public async requestReset(login: string, ctx: AuthnContext): Promise<MailRequestResult> {
    // No account has such a login: the answer of an unknown one, without a throttle key or a lookup.
    if (!isValidField(loginField, login)) {
      return { status: 'accepted' };
    }
    const keys: ThrottleKey[] = [{ kind: 'account', value: normalizeLogin(login) }, resetIpKey(ctx, ipv6PrefixOf(this.ThrottleIpv6Prefix, this.HttpIpv6Prefix))];
    const gate = await this.Throttle.attempt(keys, 'reset', ctx);
    if (!gate.allowed) {
      await this.Audit.publishIn(ctx, { type: 'throttle.block', outcome: 'failure', reason: 'throttled', data: { flow: 'reset' } });
      return { status: 'throttled', retryAfterSeconds: gate.retryAfterSeconds };
    }

    try {
      return await this.Hooks.run(
        'authn.password.reset.request',
        { login, ctx },
        async () => {
          this.Mails.defer(() => this.sendReset(login, ctx));
          return { status: 'accepted' } as const;
        },
        { mutable: [] },
      );
    } catch (err) {
      const refusal = hookRefusalOf(err, 'authn.password.reset.request');
      if (!refusal) throw err;
      await this.Audit.publishIn(ctx, { type: 'password.reset.request', outcome: 'failure', reason: refusal.reason });
      // The answer of any other login: only the audit tells.
      return { status: 'accepted' };
    }
  }

  /** Every refusal answers `invalid`; the reason goes to audit only. */
  public async redeemReset(login: string, secret: string, newPassword: string, ctx: AuthnContext): Promise<PasswordResetResult> {
    const gate = await this.Throttle.attempt([resetIpKey(ctx, ipv6PrefixOf(this.ThrottleIpv6Prefix, this.HttpIpv6Prefix))], 'reset', ctx);
    if (!gate.allowed) {
      await this.Audit.publishIn(ctx, { type: 'throttle.block', outcome: 'failure', reason: 'throttled', data: { flow: 'reset' } });
      return { status: 'throttled', retryAfterSeconds: gate.retryAfterSeconds };
    }

    // Before the lookup and the redeems: a refusal tells nothing about the login and spends no secret.
    const redeemed: { id?: IdentityRef; address?: string } = {};
    try {
      return await this.Hooks.run('authn.password.reset.redeem', { login, ctx }, () => this.redeemNow(login, secret, newPassword, ctx, redeemed), {
        mutable: [],
        output: (r: PasswordResetResult): PasswordResetOutput => (r.status === 'reset' ? { ...r, id: redeemed.id as IdentityRef, ...(redeemed.address ? { address: redeemed.address } : {}) } : r),
      });
    } catch (err) {
      const refusal = hookRefusalOf(err, 'authn.password.reset.redeem');
      if (!refusal) throw err;
      await this.Audit.publishIn(ctx, { type: 'password.reset', outcome: 'failure', reason: refusal.reason });
      return { status: 'refused', code: refusal.code };
    }
  }

  /** `redeemed` gets the identity whose password the redeem set and the address read before it, for the after hooks. */
  protected async redeemNow(login: string, secret: string, newPassword: string, ctx: AuthnContext, redeemed: { id?: IdentityRef; address?: string }): Promise<PasswordResetResult> {
    // Before the lookup and the redeems, so it tells nothing about the login and spends no secret.
    this.Revocation.assertRevocable();
    const secrets = this.secrets();
    const id = await this.Identities.findByLogin(login);
    const status = await this.Identities.status(id ?? throwaway());
    const target = id && eligible(status) ? id : null;
    const pending = target !== null && status.invitePending === true;

    // After the lookup, so the similarity rule sees the account's identifiers; before the redeems, so a violation does not
    // use up the secret. A refused account shows the rule a throwaway ref, as an unknown login does.
    const shown = await identifiersOf(this.Identities, target ?? throwaway(), login);
    const violations = await this.Policy.check(newPassword, shown);
    if (violations.length > 0) {
      return { status: 'rejected', violations };
    }

    const purpose = await this.redeemSecret(secrets, target, pending, secret);
    if (!target) {
      await this.Audit.publishIn(ctx, { type: 'password.reset', outcome: 'failure', ...(id ? { identity: id } : {}), reason: id ? 'status' : 'unknown_login' });
      return INVALID;
    }
    if (!purpose) {
      await this.Audit.publishIn(ctx, { type: 'password.reset', outcome: 'failure', identity: target, reason: 'secret' });
      return INVALID;
    }

    await this.Passwords.set(target, await this.Hasher.hash(newPassword));
    Object.assign(redeemed, { id: target, address: shown.email });
    await this.Revocation.revoke(target, ctx);

    if (purpose === 'reset') {
      await this.Audit.publishIn(ctx, { type: 'password.reset', outcome: 'success', identity: target });
    }
    // users activates an invited identity on invite.redeem, also when the invite expired and a reset link completed it.
    if (pending) {
      await this.Audit.publishIn(ctx, { type: 'invite.redeem', outcome: 'success', identity: target, ...(purpose === 'reset' ? { data: { via: 'reset' } } : {}) });
    }
    return { status: 'reset', purpose };
  }

  /**
   * What `secret` was issued for, or null. Always two redeems, on throwaway refs where no real one is due: otherwise the time
   * tells a pending invite from a missing login.
   */
  protected async redeemSecret(secrets: SecretStore, target: IdentityRef | null, pending: boolean, secret: string): Promise<'reset' | 'invite' | null> {
    const asReset = await secrets.redeem(target ?? throwaway(), 'reset', secret);
    const asInvite = await secrets.redeem(!asReset && pending && target ? target : throwaway(), 'invite', secret);
    if (asReset) return 'reset';
    return asInvite ? 'invite' : null;
  }

  /** An admin action, in the call and not throttled. */
  public async invite(id: IdentityRef, ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef }): Promise<void> {
    const actor = opts?.actor ? { actor: opts.actor } : {};
    try {
      await this.Hooks.run('authn.password.invite', { id, ...actor, ctx }, () => this.inviteNow(id, ctx, opts), { mutable: [] });
    } catch (err) {
      const refusal = hookRefusalOf(err, 'authn.password.invite');
      if (refusal) {
        await this.Audit.publishIn(ctx, { type: 'password.reset.request', outcome: 'failure', identity: id, ...actor, reason: refusal.reason, data: { purpose: 'invite' } });
      }
      throw err;
    }
  }

  protected async inviteNow(id: IdentityRef, ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef }): Promise<void> {
    const sent = await this.Mails.request(id, 'invite', this.InviteTtlSeconds);
    // No event type exists for issuing an invite; it is recorded as a request of purpose invite.
    await this.Audit.publishIn(ctx, {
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
      await this.Audit.publishIn(ctx, { ...event, outcome: 'failure', reason: 'status', data });
      throw new InvalidArgument('The account does not wait for an invitation', 'id');
    }

    try {
      return await this.Hooks.run('authn.password.invite', { id, ...actor, ctx }, () => this.inviteLinkNow(id, ctx, opts), { mutable: [], output: (_link: InviteLink) => undefined });
    } catch (err) {
      const refusal = hookRefusalOf(err, 'authn.password.invite');
      if (refusal) {
        await this.Audit.publishIn(ctx, { ...event, outcome: 'failure', reason: refusal.reason, data });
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
    const to = await this.Delivery.recipient(id, 'invite');
    if (!to.email) {
      throw new InvalidArgument('The account has no email address, which an invitation link names', 'id');
    }
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    const issued = await this.Delivery.issueTo(id, 'invite', ttlSeconds, to.email);
    if (!issued) {
      throw new InvalidOperation('The address of the account changed while its invitation link was made; ask for the link again');
    }
    const mailed = opts?.mail === true && (await this.Delivery.sendIssued({ identity: id, purpose: 'invite', to, ...issued, ttlSeconds }));
    await this.Audit.publishIn(ctx, { type: 'password.reset.request', outcome: 'success', identity: id, ...(opts?.actor ? { actor: opts.actor } : {}), data: { purpose: 'invite', via: 'link', mailed } });
    return { url: issued.link, expiresAt, mailed };
  }

  /** Dispatched without a secret: the mail points at the reset page. An identity that cannot sign in gets none. */
  public async notifyAccountExists(id: IdentityRef, _ctx: AuthnContext): Promise<void> {
    if (eligible(await this.Identities.status(id))) {
      await this.Mails.request(id, 'account-exists', this.ResetTtlSeconds);
    }
  }

  protected async sendReset(login: string, ctx: AuthnContext): Promise<void> {
    const id = await this.Identities.findByLogin(login);
    if (!id) {
      await this.Audit.publishIn(ctx, { type: 'password.reset.request', outcome: 'failure', reason: 'unknown_login' });
      return;
    }
    if (!eligible(await this.Identities.status(id))) {
      await this.Audit.publishIn(ctx, { type: 'password.reset.request', outcome: 'failure', identity: id, reason: 'status' });
      return;
    }
    const sent = await this.Mails.request(id, 'reset', this.ResetTtlSeconds);
    await this.Audit.publishIn(ctx, { type: 'password.reset.request', outcome: sent ? 'success' : 'failure', identity: id, ...(sent ? {} : { reason: 'no_mailer' }) });
  }

  protected secrets(): SecretStore {
    if (!this.Secrets) {
      throw new InvalidOperation('The reset and invite flows need a SecretStore, and none is registered');
    }
    return this.Secrets;
  }
}
