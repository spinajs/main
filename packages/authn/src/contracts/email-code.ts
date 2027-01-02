import { Service } from '@spinajs/di';
import type { AuthnContext, IdentityRef } from './credentials.js';
import type { MailRequestResult } from './mail-request.js';

/** Mails single-use codes, for a login and for the email code step. Implemented by @spinajs/authn-local. */
export abstract class EmailCodeService extends Service {
  /**
   * POST /auth/code/request. Counts the attempt in the 'reset' flow (login and IP keys) before anything else, then answers at once
   * with the same result whether or not the account exists; the code is issued when the mail is sent. An identity that is
   * not active, or whose address the store reports unverified, gets none.
   */
  abstract requestCode(login: string, ctx: AuthnContext): Promise<MailRequestResult>;
  /** Mails a code to `id` for the email code step (POST /auth/mfa/challenge); counted in the 'mfa' flow, with the codes it checks. */
  abstract challengeCode(id: IdentityRef, ctx: AuthnContext): Promise<MailRequestResult>;
}
