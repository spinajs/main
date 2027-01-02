import { Autoinject, Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import '../register-schema.js';
import { IdentityStatusCheck } from '@spinajs/authn';
import { AuthnAudit } from '@spinajs/authn/audit';
import type { AuthnEventBody } from '@spinajs/authn/audit';
import { isValidField, loginField } from '@spinajs/authn/schemas';
import { AuthnThrottle, EmailCodeService, IdentityStore, ipv6PrefixOf } from '@spinajs/authn/contracts';
import type { AuthnContext, IdentityRef, MailRequestResult, ThrottleKey } from '@spinajs/authn/contracts';

import { AuthnMailRequests } from '../mail/requests.js';
import { normalizeLogin } from '../strategy.js';
import { resetIpKey } from '../throttle-keys.js';

@Injectable(EmailCodeService)
export class LocalEmailCodeService extends EmailCodeService {
  @Config('authn.throttle.ipv6Prefix')
  protected ThrottleIpv6Prefix: unknown;

  @Config('http.throttle.ipv6Prefix')
  protected HttpIpv6Prefix: unknown;

  @Config('authn.local.emailCode.ttlSeconds')
  protected EmailCodeTtlSeconds: number;

  // Before the mails: the container disposes in reverse, and the deferred lookups still publish.
  @Autoinject(AuthnAudit)
  protected Audit: AuthnAudit;

  @Autoinject(IdentityStore)
  protected Identities: IdentityStore;

  @Autoinject(IdentityStatusCheck)
  protected StatusCheck: IdentityStatusCheck;

  @Autoinject(AuthnThrottle)
  protected Throttle: AuthnThrottle;

  @Autoinject(AuthnMailRequests)
  protected Mails: AuthnMailRequests;

  /**
   * Counts first; then the lookup, issue, mail and audit run as deferred work, so the answer and its timing are the same for
   * known and unknown logins.
   */
  public async requestCode(login: string, ctx: AuthnContext): Promise<MailRequestResult> {
    if (!isValidField(loginField, login)) {
      return { status: 'accepted' };
    }
    const keys: ThrottleKey[] = [{ kind: 'account', value: `code:${normalizeLogin(login)}` }, resetIpKey(ctx, ipv6PrefixOf(this.ThrottleIpv6Prefix, this.HttpIpv6Prefix))];
    const gate = await this.Throttle.attempt(keys, 'reset', ctx);
    if (!gate.allowed) {
      await this.audit(ctx, { type: 'throttle.block', outcome: 'failure', reason: 'throttled', data: { flow: 'code' } });
      return { status: 'throttled', retryAfterSeconds: gate.retryAfterSeconds };
    }

    this.Mails.defer(() => this.sendLoginCode(login, ctx));
    return { status: 'accepted' };
  }

  /**
   * Counts first, with the wrong codes, on the account alone: a request nobody answers must not slow down the others behind
   * its address. An identity that cannot get a code gets no mail and the same answer.
   */
  public async challengeCode(id: IdentityRef, ctx: AuthnContext): Promise<MailRequestResult> {
    const gate = await this.Throttle.attempt([{ kind: 'account', value: id.id }], 'mfa', ctx);
    if (!gate.allowed) {
      await this.audit(ctx, { type: 'throttle.block', outcome: 'failure', identity: id, reason: 'throttled', data: { flow: 'code' } });
      return { status: 'throttled', retryAfterSeconds: gate.retryAfterSeconds };
    }
    await this.sendCode(id, ctx, 'mfa');
    return { status: 'accepted' };
  }

  protected async sendLoginCode(login: string, ctx: AuthnContext): Promise<void> {
    const id = await this.Identities.findByLogin(login);
    if (!id) {
      await this.audit(ctx, { type: 'code.request', outcome: 'failure', reason: 'unknown_login', data: { via: 'login' } });
      return;
    }
    await this.sendCode(id, ctx, 'login');
  }

  /** Whoever owns the mailbox can use the code, so it never goes to an address the store reports unverified. */
  protected async sendCode(id: IdentityRef, ctx: AuthnContext, via: 'login' | 'mfa'): Promise<void> {
    const refused = await this.StatusCheck.refusal(id, { requireVerifiedAddress: true });
    if (refused) {
      await this.audit(ctx, { type: 'code.request', outcome: 'failure', identity: id, reason: refused, data: { via } });
      return;
    }
    const sent = await this.Mails.request(id, 'code', this.EmailCodeTtlSeconds);
    await this.audit(ctx, { type: 'code.request', outcome: sent ? 'success' : 'failure', identity: id, ...(sent ? {} : { reason: 'no_mailer' }), data: { via } });
  }

  protected async audit(ctx: AuthnContext, e: AuthnEventBody): Promise<void> {
    await this.Audit.publishIn(ctx, e);
  }
}
