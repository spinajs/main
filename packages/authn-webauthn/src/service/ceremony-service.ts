import { generateKeyPairSync } from 'node:crypto';
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';
import type { AuthenticationResponseJSON, PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON, RegistrationResponseJSON, VerifiedAuthenticationResponse } from '@simplewebauthn/server';
import { Config } from '@spinajs/configuration';
import '../schema.js';
import { Autoinject, Injectable } from '@spinajs/di';
import { InvalidOperation, InvalidOption } from '@spinajs/exceptions';
import { IdentityStore } from '@spinajs/authn/contracts';
import type { IdentityRef, PasskeyCeremony } from '@spinajs/authn/contracts';
import { identityKey } from '@spinajs/authn-orm/identity';
import { encodeB64url, randomToken } from '@spinajs/util/crypto';

import { userHandleOf } from '../ceremony.js';
import { WebAuthnChallengeStore } from '../challenge.js';
import type { WebAuthnCeremony, WebAuthnChallenge } from '../challenge.js';
import { WebAuthnCredentialStore } from '../contracts.js';
import type { WebAuthnCredential } from '../contracts.js';
import type { WebAuthnOptions } from '../options.js';
import { CHALLENGE_ID_MAX } from '../store/checks.js';

export interface VerifiedAssertion {
  /** The owner of the stored credential. */
  readonly identity: IdentityRef;
  readonly userVerified: boolean;
}

const descriptors = (credentials: readonly WebAuthnCredential[]) => credentials.map((c) => ({ id: c.credentialId, ...(c.transports ? { transports: [...c.transports] } : {}) }));

function missing(store: string): never {
  throw new InvalidOperation(`no ${store} is registered; import "@spinajs/authn-webauthn/db" or register one`);
}

/** A credential whose key no authenticator holds. */
function unknownCredential(): WebAuthnCredential {
  const { publicKey } = generateKeyPairSync('ed25519');
  const x = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url');
  // COSE_Key { 1: 1 (OKP), 3: -8 (EdDSA), -1: 6 (Ed25519), -2: x }
  const cose = Buffer.concat([Buffer.from([0xa4, 0x01, 0x01, 0x03, 0x27, 0x20, 0x06, 0x21, 0x58, 0x20]), x]);
  return { credentialId: 'unknown', identity: { type: 'user', id: 'unknown' }, publicKey: new Uint8Array(cose), counter: 0, createdAt: new Date(0) };
}

/**
 * The WebAuthn ceremonies that the passkey service, the second factor and the passkey login share: it issues the browser
 * options with their challenge and checks the response. Every check uses its challenge up first, whatever it answers.
 */
@Injectable()
export class WebAuthnCeremonyService {
  @Config('authn.webauthn')
  protected Options: WebAuthnOptions;

  // Optional, as an app may load this package and use only TOTP: it starts, and a ceremony names what is missing.
  @Autoinject(WebAuthnCredentialStore, { optional: true })
  protected CredentialStore: WebAuthnCredentialStore | undefined;

  @Autoinject(WebAuthnChallengeStore, { optional: true })
  protected ChallengeStore: WebAuthnChallengeStore | undefined;

  @Autoinject(IdentityStore, { optional: true })
  protected IdentityStore: IdentityStore | undefined;

  private readonly unknown = unknownCredential();

  /** Throws while no credential store is registered. */
  public get credentials(): WebAuthnCredentialStore {
    return this.CredentialStore ?? missing('WebAuthnCredentialStore');
  }

  /** False rather than a throw without a credential store: TotpService asks every registered MfaStep, also in apps that use only TOTP. */
  public async enrolled(id: IdentityRef): Promise<boolean> {
    return !!this.CredentialStore && (await this.CredentialStore.listFor(id)).length > 0;
  }

  /** Creation options for a new credential of `id`; `discoverable` requires a passkey, otherwise one is only preferred. */
  public async beginRegistration(id: IdentityRef, now: Date, discoverable: boolean): Promise<PasskeyCeremony> {
    const { rpName, rpId, userVerification, challengeTtlSeconds } = this.startable();
    const shown = await this.IdentityStore?.display(id);
    const options = await generateRegistrationOptions({
      rpName,
      rpID: rpId,
      userName: shown?.email || shown?.name || id.id,
      userID: userHandleOf(id),
      timeout: challengeTtlSeconds * 1000,
      attestationType: 'none',
      excludeCredentials: descriptors(await this.credentials.listFor(id)),
      authenticatorSelection: { residentKey: discoverable ? 'required' : 'preferred', userVerification },
    });
    return this.issue('register', options, now, id);
  }

  /**
   * Request options for a login with any passkey, or with `identity` for a second factor that only its credentials can
   * answer. Throws `PasskeyChallengesFull` while `maxRows` challenges are stored.
   */
  public async beginAssertion(now: Date, identity?: IdentityRef, maxRows?: number): Promise<PasskeyCeremony> {
    const { rpId, userVerification, challengeTtlSeconds } = this.startable();
    const allowed = identity ? await this.credentials.listFor(identity) : [];
    const options = await generateAuthenticationOptions({
      rpID: rpId,
      timeout: challengeTtlSeconds * 1000,
      userVerification,
      ...(allowed.length > 0 ? { allowCredentials: descriptors(allowed) } : {}),
    });
    return this.issue(identity ? 'mfa' : 'login', options, now, identity, maxRows);
  }

  /** The credential that `response` registers for `id`, not stored yet, or null when it does not verify. */
  public async verifyRegistration(id: IdentityRef, challengeId: unknown, response: RegistrationResponseJSON | null, now: Date, name?: string): Promise<WebAuthnCredential | null> {
    const challenge = await this.takeChallenge(challengeId, 'register', now, id);
    if (!challenge || !response) return null;
    const { origins, rpId, userVerification } = this.Options;
    const result = await verifyRegistrationResponse({ response, expectedChallenge: challenge.challenge, expectedOrigin: [...origins], expectedRPID: rpId, requireUserVerification: userVerification === 'required' }).catch(() => null);
    if (!result?.verified || result.registrationInfo.credential.id !== response.id) return null;
    const { credential, aaguid } = result.registrationInfo;
    const transports = Array.isArray(response.response.transports) ? response.response.transports.filter((t) => typeof t === 'string') : [];
    return {
      credentialId: credential.id,
      identity: { type: id.type, id: id.id },
      publicKey: new Uint8Array(credential.publicKey),
      counter: credential.counter,
      ...(transports.length > 0 ? { transports } : {}),
      aaguid,
      ...(name !== undefined ? { name } : {}),
      createdAt: new Date(now.getTime()),
    };
  }

  /**
   * Who answered a login challenge with `response`, or with `identity` its second-factor challenge; null when nobody did.
   * With `identity`, the challenge and the credential must both be its own. Moves the signature counter of the credential.
   */
  public async verifyAssertion(challengeId: unknown, response: AuthenticationResponseJSON, now: Date, identity?: IdentityRef): Promise<VerifiedAssertion | null> {
    const challenge = await this.takeChallenge(challengeId, identity ? 'mfa' : 'login', now, identity);
    if (!challenge) return null;
    const stored = await this.credentials.get(response.id);
    const credential = stored && (!identity || identityKey(stored.identity) === identityKey(identity)) ? stored : null;
    // An unknown credential goes through the same check, so the answer time does not tell which ones are registered.
    const result = await this.checkAssertion(response, challenge, credential ?? this.unknown).catch(() => null);
    if (!credential || !result?.verified) return null;
    const handle = response.response.userHandle;
    if (handle !== undefined && handle !== encodeB64url(userHandleOf(credential.identity))) return null;
    const { newCounter, userVerified } = result.authenticationInfo;
    if (!(await this.credentials.advance(credential.credentialId, credential.counter, newCounter, now))) return null;
    return { identity: { type: credential.identity.type, id: credential.identity.id }, userVerified };
  }

  protected async checkAssertion(response: AuthenticationResponseJSON, challenge: WebAuthnChallenge, credential: WebAuthnCredential): Promise<VerifiedAuthenticationResponse> {
    const { origins, rpId, userVerification } = this.Options;
    return verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge.challenge,
      expectedOrigin: [...origins],
      expectedRPID: rpId,
      credential: { id: credential.credentialId, publicKey: new Uint8Array(credential.publicKey), counter: credential.counter },
      requireUserVerification: userVerification === 'required',
    });
  }

  private get challenges(): WebAuthnChallengeStore {
    return this.ChallengeStore ?? missing('WebAuthnChallengeStore');
  }

  /** Without an origin no response can verify, and the browser would hear only `invalid_response`. */
  private startable(): WebAuthnOptions {
    if (this.Options.origins.length === 0) throw new InvalidOption('authn.webauthn.origins is empty: list the exact origins (scheme, host, port) of your site, e.g. https://example.com');
    return this.Options;
  }

  /** Stores the challenge that `options` carry. */
  private async issue(purpose: WebAuthnCeremony, options: PublicKeyCredentialCreationOptionsJSON | PublicKeyCredentialRequestOptionsJSON, now: Date, identity?: IdentityRef, maxRows?: number): Promise<PasskeyCeremony> {
    const id = randomToken(16);
    const expiresAt = new Date(now.getTime() + this.Options.challengeTtlSeconds * 1000);
    await this.challenges.put({ id, challenge: options.challenge, purpose, ...(identity ? { identity: { type: identity.type, id: identity.id } } : {}), expiresAt }, maxRows);
    return { challengeId: id, options: { ...options } };
  }

  /** Null unless challenge `id` is live at `now`, of `purpose` and issued to `identity`; one that does not fit is used up all the same. */
  private async takeChallenge(id: unknown, purpose: WebAuthnCeremony, now: Date, identity?: IdentityRef): Promise<WebAuthnChallenge | null> {
    if (typeof id !== 'string' || id === '' || id.length > CHALLENGE_ID_MAX) return null;
    const challenge = await this.challenges.take(id, now);
    if (!challenge || challenge.purpose !== purpose) return null;
    if (!identity) return challenge.identity ? null : challenge;
    return challenge.identity && identityKey(challenge.identity) === identityKey(identity) ? challenge : null;
  }
}
