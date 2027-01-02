import { Autoinject, Injectable } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { IdentityStore, MfaEnrolmentMarks, MfaStep, PasswordService, SecretStore } from '@spinajs/authn/contracts';
import type { AuthnContext, CodeRequestResult, IdentityRef } from '@spinajs/authn/contracts';

import { EmailCodes } from './codes.js';
import { EmailCodeAddressUnverified, EmailCodeAlreadyEnrolled, EmailCodeInvalid, EmailCodeThrottled } from './errors.js';

export const EMAIL_CODE_STEP = 'email-code';

/** `a***@example.com`: enough to recognise the mailbox, nothing to look up. */
function masked(email: string): string {
  const at = email.lastIndexOf('@');
  return at <= 0 ? '***' : `${email[0]}***${email.slice(at)}`;
}

/**
 * A second factor by a code mailed to the verified address (A36). Login asks for it like any step; `challenge` mails the code
 * (POST /auth/mfa/challenge). Nothing secret is stored: enrolment is a mark per identity (`MfaEnrolmentMarks`), the code and
 * its attempts live in the SecretStore. There are no recovery codes: the mailbox is the recovery.
 */
@Injectable(MfaStep)
export class EmailCodeMfaStep extends MfaStep {
  readonly name = EMAIL_CODE_STEP;

  // Optional: TotpService asks every registered MfaStep whether the identity is enrolled, also in apps that load this
  // package and do not use the step.
  @Autoinject(SecretStore, { optional: true })
  protected Secrets: SecretStore | undefined;

  @Autoinject(IdentityStore, { optional: true })
  protected Identities: IdentityStore | undefined;

  @Autoinject(MfaEnrolmentMarks, { optional: true })
  protected Marks: MfaEnrolmentMarks | undefined;

  @Autoinject(PasswordService, { optional: true })
  protected Passwords: PasswordService | undefined;

  private _codes?: EmailCodes;

  /** False, not a throw, without a `MfaEnrolmentMarks`: nothing can be enrolled then. */
  public async enrolled(id: IdentityRef): Promise<boolean> {
    return this.Marks !== undefined && (await this.Marks.has(id, this.name));
  }

  /** Throws `EmailCodeAlreadyEnrolled`, `EmailCodeAddressUnverified` (the store must report the address verified) or `EmailCodeThrottled`. */
  public async beginEnrolment(id: IdentityRef): Promise<{ provisioning: string }> {
    if (await this.enrolled(id)) {
      throw new EmailCodeAlreadyEnrolled('The email code is already enrolled for this identity; disable it first');
    }
    const identities = this.needed(this.Identities, 'IdentityStore');
    const email = (await identities.display(id)).email;
    if (!email || (await identities.status(id)).addressVerified !== true) {
      throw new EmailCodeAddressUnverified('The email code needs a verified email address');
    }
    const sent = await this.request(id, { now: new Date(), purpose: 'request' });
    if (sent.status === 'throttled') {
      throw new EmailCodeThrottled('Too many codes were requested; try again later', sent.retryAfterSeconds);
    }
    return { provisioning: masked(email) };
  }

  /** Throws `EmailCodeInvalid` for a wrong, spent or missing code and `EmailCodeAlreadyEnrolled` when another confirmation won. */
  public async confirmEnrolment(id: IdentityRef, response: string): Promise<{ recoveryCodes?: readonly string[] }> {
    if (await this.enrolled(id)) {
      throw new EmailCodeAlreadyEnrolled('The email code is already enrolled for this identity');
    }
    if (!(await this.codes().verify(id, response))) {
      throw new EmailCodeInvalid('The code does not match');
    }
    if (!(await this.marks().mark(id, this.name))) {
      throw new EmailCodeAlreadyEnrolled('The email code is already enrolled for this identity');
    }
    return {};
  }

  public async verify(id: IdentityRef, response: string): Promise<boolean> {
    return (await this.enrolled(id)) && (await this.codes().verify(id, response));
  }

  /** Mails a code to an enrolled identity; a throttled or unenrolled request sends nothing and says nothing. */
  public async challenge(id: IdentityRef, ctx: AuthnContext): Promise<void> {
    if (await this.enrolled(id)) {
      await this.request(id, ctx);
    }
  }

  public async disable(id: IdentityRef): Promise<void> {
    await this.marks().unmark(id, this.name);
  }

  private async request(id: IdentityRef, ctx: AuthnContext): Promise<CodeRequestResult> {
    if (typeof this.Passwords?.challengeCode !== 'function') {
      throw new InvalidOperation('The email code step needs a PasswordService that sends codes (@spinajs/authn-local)');
    }
    return this.Passwords.challengeCode(id, ctx);
  }

  private codes(): EmailCodes {
    return (this._codes ??= new EmailCodes(this.needed(this.Secrets, 'SecretStore')));
  }

  private marks(): MfaEnrolmentMarks {
    return this.needed(this.Marks, 'MfaEnrolmentMarks');
  }

  private needed<T>(dependency: T | undefined, name: string): T {
    if (!dependency) {
      throw new InvalidOperation(`The email code step needs a ${name}, and none is registered`);
    }
    return dependency;
  }
}
