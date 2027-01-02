import { Service } from '@spinajs/di';
import type { AuthnContext, IdentityRef } from './credentials.js';
import type { MailRequestResult } from './mail-request.js';
import type { PasswordRefusal } from './password.js';
import type { PrincipalRef } from './principal.js';

export type PasswordResetResult = { readonly status: 'reset'; readonly purpose: 'reset' | 'invite' } | PasswordRefusal;

/** An invitation link, handed out once. Whoever holds it can set the password of the account: never log, store or queue it. */
export interface InviteLink {
  readonly url: string;
  readonly expiresAt: Date;
  /** Whether the same link was also mailed to the account. */
  readonly mailed: boolean;
}

/** Sets a password with a secret from a mail instead of the old password: the reset and the invitation. Implemented by @spinajs/authn-local. */
export abstract class PasswordResetService extends Service {
  /**
   * POST /auth/password/reset-request. Counts the attempt in the 'reset' flow (IP and account keys) before anything else, then answers
   * at once with the same result whether or not the account exists. Returns no secret: it is issued and rendered when the mail is sent.
   */
  abstract requestReset(login: string, ctx: AuthnContext): Promise<MailRequestResult>;
  /**
   * POST /auth/password/reset. Counts the attempt against the 'reset' flow's IP key only (the account key would refuse a link redeemed
   * soon after its request), resolves the login, then checks the policy, then the secret, so a violation does not use up the secret.
   * Only `similar_to_identifier` depends on the account: the policy compares the password with the identifiers of an eligible one.
   * Single use; takes the same time for an unknown login. Accepts purpose 'reset', or 'invite' while the identity has a pending
   * invite. Revokes every session of the identity, incl. those where it is the impersonator, and with
   * authn.local.reset.revokeTokens every token.
   */
  abstract redeemReset(login: string, secret: string, newPassword: string, ctx: AuthnContext): Promise<PasswordResetResult>;
  /** Issues a secret of purpose 'invite' and has it mailed; returns no secret. users marks the identity invite-pending. */
  abstract invite(id: IdentityRef, ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef }): Promise<void>;
  /**
   * The invitation as a link for the caller to pass on: the one secret an administrator may read, once, in the answer to the call
   * that issued it. It voids every earlier invite secret of `id`; with `mail` the owner is also sent this same link. Throws for an
   * identity that does not wait for an invitation. Whoever hands the link out vouches for the address: redeeming it marks the
   * address verified, as for a mailed invitation, although nobody proved it.
   */
  abstract inviteLink(id: IdentityRef, ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef; readonly mail?: boolean }): Promise<InviteLink>;
  /** Throws when `inviteLink` has no page to link to. For a caller that writes something before it asks for the link. */
  abstract assertInviteLinkUrl(): void;
  /**
   * Tells the owner of `id` that someone tried to register with their address: a mail of purpose 'account-exists' that holds no
   * secret and points at the reset page. Dispatched, not awaited to delivery.
   */
  abstract notifyAccountExists(id: IdentityRef, ctx: AuthnContext): Promise<void>;
}
