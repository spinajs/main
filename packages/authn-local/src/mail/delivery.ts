import { Autoinject, Injectable, PerChildInstance } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import '../register-schema.js';
import { errorClassOf, InvalidOperation } from '@spinajs/exceptions';
import { Log, Logger } from '@spinajs/log-common';
import { IdentityAddressChange, IdentityStore, SecretStore } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';

import { EMAIL_CODE_PURPOSE, EmailCodes } from '../email-code/codes.js';
import { PasswordMailer } from '../mailer.js';
import type { PasswordMail } from '../mailer.js';
import type { AuthnMailPurpose, AuthnMailRequest } from './contracts.js';
import { emailChangePurpose, parseVerifySecret, verifySecretOf } from './verify-secret.js';

/** What a mail carries: the secret, the page that redeems it and the link made of both. */
export type IssuedSecret = Pick<PasswordMail, 'secret' | 'url' | 'link' | 'code'>;

/** The SecretStore purpose of the secret a mail of `purpose` to `address` holds. */
const secretPurpose = (purpose: AuthnMailPurpose, address: string): string => (purpose === 'code' ? EMAIL_CODE_PURPOSE : purpose === 'email-change' ? emailChangePurpose(address) : purpose);

/** POST /auth/verify redeems both, so both carry their identity (`verifySecretOf`). */
const redeemedByVerify = (purpose: AuthnMailPurpose): boolean => purpose === 'verify' || purpose === 'email-change';

/** `base` with the `token` and `email` query parameters the redemption page reads; '' when `base` is no absolute URL. */
function linkOf(base: string, secret: string, email: string): string {
  if (!URL.canParse(base)) return '';
  const url = new URL(base);
  url.searchParams.set('token', secret);
  url.searchParams.set('email', email);
  return url.toString();
}

/** Issues the secret of an authn mail and sends the mail through the `PasswordMailer` at once, so no secret waits anywhere. */
@Injectable()
@PerChildInstance()
export class AuthnMailDelivery {
  @Config('authn.local.reset.url')
  protected ResetUrl: string;

  @Config('authn.local.verify.url')
  protected VerifyUrl: string;

  @Logger('authn-local')
  protected Log: Log;

  @Autoinject(IdentityStore)
  protected Identities: IdentityStore;

  @Autoinject(SecretStore, { optional: true })
  protected Secrets: SecretStore | undefined;

  @Autoinject(EmailCodes)
  protected Codes: EmailCodes;

  @Autoinject(PasswordMailer, { optional: true })
  protected Mailer: PasswordMailer | undefined;

  @Autoinject(IdentityAddressChange, { optional: true })
  protected AddressChange: IdentityAddressChange | undefined;

  /** False, with a warning, while no `PasswordMailer` is registered: nothing is issued or dispatched then. */
  public canSend(id: IdentityRef, purpose: AuthnMailPurpose): boolean {
    if (!this.Mailer) {
      this.Log.warn({ purpose, identityType: id.type, identityId: id.id }, 'No PasswordMailer is registered: the ${purpose} mail for ${identityType} ${identityId} was not sent');
    }
    return this.Mailer !== undefined;
  }

  /** False when there is no mailer, no address, the address changed meanwhile, or the request is older than its ttl. */
  public async deliver(request: AuthnMailRequest): Promise<boolean> {
    const { identity: id, purpose, ttlSeconds } = request;
    const log = { purpose, identityType: id.type, identityId: id.id };
    const requestedAt = request.requestedAt.getTime();
    // A link issued now would already be past the lifetime the request asked for.
    if (!Number.isFinite(requestedAt) || Date.now() > requestedAt + ttlSeconds * 1000) {
      this.Log.warn(log, 'The ${purpose} mail for ${identityType} ${identityId} was requested longer ago than its lifetime and is dropped');
      return false;
    }
    if (!this.canSend(id, purpose)) return false;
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
    await this.Mailer!.send({ identity: id, purpose, to, ...issued, ttlSeconds, ...(request.lang ? { lang: request.lang } : {}) });
    return true;
  }

  /** Sends a mail whose secret the caller issued and holds, so a failure is logged and not thrown. */
  public async sendIssued(mail: PasswordMail): Promise<boolean> {
    if (!this.canSend(mail.identity, mail.purpose)) return false;
    try {
      await this.Mailer!.send(mail);
      return true;
    } catch (err) {
      this.Log.warn({ purpose: mail.purpose, identityType: mail.identity.type, identityId: mail.identity.id, errorName: errorClassOf(err) }, 'The ${purpose} mail for ${identityType} ${identityId} was not sent: ${errorName}');
      return false;
    }
  }

  /** The secret of a mail to `address`, or null when the address changed meanwhile: that voids only the secrets issued before the change, and this one may be later. */
  public async issueTo(id: IdentityRef, purpose: AuthnMailPurpose, ttlSeconds: number, address: string): Promise<IssuedSecret | null> {
    const issued = await this.issueFor(id, purpose, ttlSeconds, address);
    if (issued.secret && (await this.recipient(id, purpose)).email !== address) {
      await this.spend(id, purpose, issued.secret, address);
      return null;
    }
    return issued;
  }

  /** What the store shows for `id`; an email-change mail goes to the pending address, or nowhere when nothing is pending any more. */
  public async recipient(id: IdentityRef, purpose: AuthnMailPurpose): Promise<{ email?: string; name?: string }> {
    const shown = await this.Identities.display(id);
    if (purpose !== 'email-change') return shown;
    const email = await this.AddressChange?.pending(id);
    return { ...(email ? { email } : {}), ...(shown.name ? { name: shown.name } : {}) };
  }

  /** Redeems a secret nobody was mailed. Issuing another would void it too, but also a newer one, mailed to the new address. */
  protected async spend(id: IdentityRef, purpose: AuthnMailPurpose, secret: string, address: string): Promise<void> {
    const raw = redeemedByVerify(purpose) ? (parseVerifySecret(secret)?.raw ?? '') : secret;
    await this.secrets().redeem(id, secretPurpose(purpose, address), raw);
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

  protected secrets(): SecretStore {
    if (!this.Secrets) {
      throw new InvalidOperation('The authn mails need a SecretStore, and none is registered');
    }
    return this.Secrets;
  }
}
