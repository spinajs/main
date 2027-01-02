import { Autoinject, Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import './register-schema.js';
import { AuthnAudit } from '@spinajs/authn/audit';
import type { AuthnEventBody } from '@spinajs/authn/audit';
import { InvalidOperation } from '@spinajs/exceptions';
import { isValidField, secretField } from '@spinajs/authn/schemas';
import { Hooks } from '@spinajs/hooks';
import { hookRefusalOf } from '@spinajs/authn/hooks';
import { AddressVerificationService, AuthnThrottle, IdentityAddressChange, IdentityAddressVerifier, IdentityStore, SecretStore, ipv6PrefixOf } from '@spinajs/authn/contracts';
import type { AddressVerificationResult, AuthnContext, IdentityRef, MailRequestResult, ThrottleKey } from '@spinajs/authn/contracts';

import { eligible } from './eligible.js';
import { AuthnMailRequests } from './mail/requests.js';
import { emailChangePurpose, parseVerifySecret } from './mail/verify-secret.js';
import { resetIpKey } from './throttle-keys.js';
import { throwaway } from './throwaway.js';

const INVALID = { status: 'invalid' } as const;

/** Its own account key: a verify request must not use up the reset request of the same account. */
const verifyKey = (id: IdentityRef): ThrottleKey => ({ kind: 'account', value: `verify:${id.type}:${id.id}` });

/** Its own account key: an email change request must not use up the reset or verify request of the same account. */
const emailChangeKey = (id: IdentityRef): ThrottleKey => ({ kind: 'account', value: `email-change:${id.type}:${id.id}` });

@Injectable(AddressVerificationService)
export class LocalAddressVerificationService extends AddressVerificationService {
  @Config('authn.throttle.ipv6Prefix')
  protected ThrottleIpv6Prefix: unknown;

  @Config('http.throttle.ipv6Prefix')
  protected HttpIpv6Prefix: unknown;

  @Config('authn.local.verify.ttlSeconds')
  protected VerifyTtlSeconds: number;

  @Autoinject(AuthnAudit)
  protected Audit: AuthnAudit;

  @Autoinject(IdentityStore)
  protected Identities: IdentityStore;

  @Autoinject(AuthnThrottle)
  protected Throttle: AuthnThrottle;

  @Autoinject(SecretStore, { optional: true })
  protected Secrets: SecretStore | undefined;

  @Autoinject(IdentityAddressVerifier, { optional: true })
  protected Verifier: IdentityAddressVerifier | undefined;

  @Autoinject(IdentityAddressChange, { optional: true })
  protected AddressChange: IdentityAddressChange | undefined;

  @Autoinject(Hooks)
  protected Hooks: Hooks;

  @Autoinject(AuthnMailRequests)
  protected Mails: AuthnMailRequests;

  /** Counts first; an identity that cannot verify or is verified already gets no mail and the same answer. */
  public async requestVerification(id: IdentityRef, ctx: AuthnContext): Promise<MailRequestResult> {
    const gate = await this.Throttle.attempt([verifyKey(id)], 'reset', ctx);
    if (!gate.allowed) {
      await this.audit(ctx, { type: 'throttle.block', outcome: 'failure', identity: id, reason: 'throttled', data: { flow: 'verify' } });
      return { status: 'throttled', retryAfterSeconds: gate.retryAfterSeconds };
    }

    try {
      return await this.Hooks.run('authn.address.verify.request', { id, ctx }, () => this.requestVerificationNow(id, ctx), { mutable: [] });
    } catch (err) {
      const refusal = hookRefusalOf(err, 'authn.address.verify.request');
      if (!refusal) throw err;
      await this.audit(ctx, { type: 'address.verify.request', outcome: 'failure', identity: id, reason: refusal.reason });
      return { status: 'accepted' };
    }
  }

  protected async requestVerificationNow(id: IdentityRef, ctx: AuthnContext): Promise<MailRequestResult> {
    const status = await this.Identities.status(id);
    const refused = !eligible(status) ? 'status' : status.addressVerified === true ? 'verified' : null;
    if (refused) {
      await this.audit(ctx, { type: 'address.verify.request', outcome: 'failure', identity: id, reason: refused });
      return { status: 'accepted' };
    }
    const sent = await this.Mails.request(id, 'verify', this.VerifyTtlSeconds);
    await this.audit(ctx, { type: 'address.verify.request', outcome: sent ? 'success' : 'failure', identity: id, ...(sent ? {} : { reason: 'no_mailer' }) });
    return { status: 'accepted' };
  }

  /**
   * Counts first; an identity that cannot verify or has nothing pending gets no mail and the same answer. No action hook runs:
   * the action that keeps the address pending has its own (`users.email.change`).
   */
  public async requestAddressChange(id: IdentityRef, ctx: AuthnContext): Promise<MailRequestResult> {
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
    const sent = await this.Mails.request(id, 'email-change', this.VerifyTtlSeconds);
    await this.audit(ctx, { type: 'address.verify.request', outcome: sent ? 'success' : 'failure', identity: id, ...(sent ? {} : { reason: 'no_mailer' }), data });
    return { status: 'accepted' };
  }

  /** Every refusal answers `invalid`; the reason goes to audit only. */
  public async redeemVerification(secret: string, ctx: AuthnContext): Promise<AddressVerificationResult> {
    const verifier = this.AddressChange ? this.Verifier : this.verifier();
    const gate = await this.Throttle.attempt([resetIpKey(ctx, this.ipv6Prefix)], 'reset', ctx);
    if (!gate.allowed) {
      await this.audit(ctx, { type: 'throttle.block', outcome: 'failure', reason: 'throttled', data: { flow: 'verify' } });
      return { status: 'throttled', retryAfterSeconds: gate.retryAfterSeconds };
    }
    if (!isValidField(secretField, secret)) return this.malformedVerification(ctx);
    // Before the secret is read: a refusal spends no secret.
    try {
      return await this.Hooks.run('authn.address.verify', { ctx }, () => this.redeemVerificationNow(secret, ctx, verifier), { mutable: [] });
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

  protected async audit(ctx: AuthnContext, e: AuthnEventBody): Promise<void> {
    await this.Audit.publishIn(ctx, e);
  }

  protected secrets(): SecretStore {
    if (!this.Secrets) {
      throw new InvalidOperation('Address verification needs a SecretStore, and none is registered');
    }
    return this.Secrets;
  }

  protected get ipv6Prefix(): number {
    return ipv6PrefixOf(this.ThrottleIpv6Prefix, this.HttpIpv6Prefix);
  }
}
