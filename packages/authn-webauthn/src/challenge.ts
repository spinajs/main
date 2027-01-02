import type { IdentityRef } from '@spinajs/authn/contracts';

/** What a challenge was issued for: a credential registration, a passkey login, or the WebAuthn MFA step. */
export type WebAuthnCeremony = 'register' | 'login' | 'mfa';

export interface WebAuthnChallenge {
  /** base64url, 128 bits; names the challenge to the client. */
  readonly id: string;
  /** base64url, 256 bits; what the authenticator signs. */
  readonly challenge: string;
  readonly purpose: WebAuthnCeremony;
  /** The identity a registration or MFA challenge was issued to; absent for a login. */
  readonly identity?: IdentityRef;
  readonly expiresAt: Date;
}

/** Issued challenges until they are taken or expire. `DbWebAuthnChallengeStore` (`@spinajs/authn-webauthn/db`) shares them between processes. */
export abstract class WebAuthnChallengeStore {
  /** With `maxRows`, throws PasskeyChallengesFull instead of storing past that many rows. */
  abstract put(c: WebAuthnChallenge, maxRows?: number): Promise<void>;
  /** Single use: the challenge once, then null; null as well when it is expired at `now`. */
  abstract take(id: string, now: Date): Promise<WebAuthnChallenge | null>;
}
