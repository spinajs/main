import { randomBytes } from 'node:crypto';
import { Autoinject, Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import '../register-schema.js';
import { SecretStore } from '@spinajs/authn/contracts';
import type { IdentityRef, KeyChallenge, KeyChallengeRequest, KeyMaterial } from '@spinajs/authn/contracts';
import { InvalidOption, UnexpectedServerError } from '@spinajs/exceptions';
import { decodeB64url, sha256 } from '@spinajs/util/crypto';
import { isValidKid } from '../jwk/keys.js';
import { KeySignatures } from '../jwk/key-signatures.js';
import { challengeSigningInput } from './challenge.js';
import type { ChallengePurpose } from './challenge.js';

const RID_BYTES = 12;
/** `<rid>.<nonce>`. The SecretStore keeps only a hash of the nonce, so the id has to bring the nonce back. */
const ID = /^([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{22,512})$/;

/** `rid` keeps the purpose of one challenge within authn_secret.purpose (varchar 32). */
const secretPurpose = (rid: string): string => `key-challenge:${rid}`;

function readId(id: unknown): { rid: string; nonce: string } | null {
  const match = typeof id === 'string' ? ID.exec(id) : null;
  return match && { rid: match[1], nonce: match[2] };
}

/**
 * Whom the challenge is stored for. A login name that is not a kid still gets a challenge of the same shape (A02),
 * stored under a digest so anonymous input never becomes a long identity id.
 */
const identityOf = (req: KeyChallengeRequest): IdentityRef => (req.purpose === 'register' ? req.owner : { type: 'key', id: isValidKid(req.kid) ? req.kid : sha256(req.kid) });

/** Challenges that a key answers with a signature: for the proof of a new key, and for a login. Each is good for one answer. */
@Injectable()
export class KeyChallengeService {
  @Config('authn.keys.challenge')
  protected Options: { readonly ttlSeconds: number; readonly audience: string | null };

  @Config('authn.keys.assertion.audience')
  protected AssertionAudience: string | null;

  @Autoinject(SecretStore)
  protected Secrets: SecretStore;

  @Autoinject(KeySignatures)
  protected Signatures: KeySignatures;

  /** What clients name this service in the bytes they sign; null when the configuration has no audience. */
  public get audience(): string | null {
    return this.Options.audience ?? this.AssertionAudience;
  }

  public requireAudience(): void {
    if (this.audience === null) {
      throw new InvalidOption('authn.keys.challenge.audience (or authn.keys.assertion.audience) must be set to use key challenges');
    }
  }

  public async issue(req: KeyChallengeRequest, now: Date): Promise<KeyChallenge> {
    this.requireAudience();
    const { ttlSeconds } = this.Options;
    const rid = randomBytes(RID_BYTES).toString('base64url');
    const nonce = await this.Secrets.issue(identityOf(req), secretPurpose(rid), ttlSeconds);
    const id = `${rid}.${nonce}`;
    if (!readId(id)) {
      throw new UnexpectedServerError('the SecretStore must issue base64url secrets of at least 128 bits for key challenges');
    }
    return Object.freeze({ id, nonce, expiresAt: new Date(now.getTime() + ttlSeconds * 1000) });
  }

  /** The bytes a key signs to answer the challenge `id`; null for an id this service never gives, or without an audience. */
  public signingInput(purpose: ChallengePurpose, id: unknown): Buffer | null {
    const read = readId(id);
    return read && this.audience !== null ? challengeSigningInput(read, purpose, this.audience) : null;
  }

  /** Whether `signature` is the key's answer to the challenge `id` issued for `req`. Only a right answer uses the challenge up. */
  public async redeem(req: KeyChallengeRequest, key: KeyMaterial, id: unknown, signature: unknown): Promise<boolean> {
    const read = readId(id);
    const input = this.signingInput(req.purpose, id);
    const raw = decodeB64url(signature);
    if (!read || !input || !raw || !this.Signatures.verify(key, input, raw)) {
      return false;
    }
    return this.Secrets.redeem(identityOf(req), secretPurpose(read.rid), read.nonce);
  }
}
