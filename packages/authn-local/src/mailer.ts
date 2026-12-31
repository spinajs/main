import type { IdentityRef } from '@spinajs/authn/contracts';

import type { AuthnMailPurpose } from './mail/contracts.js';

export interface PasswordMail {
  readonly identity: IdentityRef;
  readonly purpose: AuthnMailPurpose;
  readonly to: { readonly email?: string; readonly name?: string };
  /** The raw single-use secret. For purpose `code`, the code itself. */
  readonly secret: string;
  /** The 6-digit code of purpose `code`; there is no link. */
  readonly code?: string;
  /** `authn.local.reset.url`, or `authn.local.verify.url`: the page that redeems the secret. */
  readonly url: string;
  /** `url` with the secret and the address in it, ready to send; the plain `url` without a secret, '' for a code and when `url` is no absolute URL. */
  readonly link: string;
  readonly ttlSeconds: number;
  readonly lang?: string;
}

/**
 * Sends reset and invite mails. The secret is issued right before `send` and exists nowhere else, except in the answer of
 * `inviteLink()`, so an implementation renders and sends at once and never puts `secret` (or `link`, which holds it) into a
 * queued, persisted or logged payload (SR-09). A failure must not carry the secret in its error either.
 */
export abstract class PasswordMailer {
  public abstract send(mail: PasswordMail): Promise<void>;
}
