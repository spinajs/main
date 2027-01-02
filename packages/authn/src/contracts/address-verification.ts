import { Service } from '@spinajs/di';
import type { AuthnContext, IdentityRef } from './credentials.js';
import type { MailRequestResult } from './mail-request.js';

/**
 * 'invalid' is the one answer for a wrong, used, expired or other-purpose secret and for an identity that cannot verify (A02).
 * 'throttled': the client ip is in backoff in the 'reset' flow; the secret was not looked at.
 */
export type AddressVerificationResult = { readonly status: 'verified' } | { readonly status: 'invalid' } | { readonly status: 'throttled'; readonly retryAfterSeconds: number };

/** Proves that an identity holds its email address, or the one it moves to. Implemented by @spinajs/authn-local. */
export abstract class AddressVerificationService extends Service {
  /**
   * POST /auth/verify/request. Counts the attempt in the 'reset' flow (account key), then answers at once; the secret of purpose
   * 'verify' is issued when the mail is sent. An address already verified gets no mail and the same answer.
   */
  abstract requestVerification(id: IdentityRef, ctx: AuthnContext): Promise<MailRequestResult>;
  /**
   * Mails a single-use link to the address `IdentityAddressChange.pending(id)` names, read when the mail is delivered (secret
   * purpose 'email-change:<address hash>'). Counts in the 'reset' flow on its own account key; an identity that cannot verify or
   * has nothing pending gets no mail and the same answer. POST /auth/verify redeems it.
   */
  abstract requestAddressChange(id: IdentityRef, ctx: AuthnContext): Promise<MailRequestResult>;
  /**
   * POST /auth/verify. Single use; marks the address verified through IdentityAddressVerifier, or, for a secret of an email
   * change, moves the identity to its pending address through IdentityAddressChange.
   */
  abstract redeemVerification(secret: string, ctx: AuthnContext): Promise<AddressVerificationResult>;
}
