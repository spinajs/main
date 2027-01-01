import type { KeyObject } from 'node:crypto';
import type { KeyAlgorithm, KeyChallenge } from '@spinajs/authn/contracts';
import { encodeB64url } from '@spinajs/util/crypto';
import { signRaw } from '../jwk/signature.js';

export type ChallengePurpose = 'register' | 'login';

/**
 * The bytes a key signs to answer a challenge: UTF-8 of `spinajs-key-<purpose>:<nonce>:<audience>`. Nonces are
 * base64url, so the first ':' after one ends it and the input has exactly one reading. The purpose keeps
 * a login signature from proving a registration; the audience is the service as the client knows it (never taken from
 * the challenge answer), so a service that relays another one's challenge gets a signature the other one refuses.
 */
export function challengeSigningInput(challenge: Pick<KeyChallenge, 'nonce'>, purpose: ChallengePurpose, audience: string): Buffer {
  return Buffer.from(`spinajs-key-${purpose}:${challenge.nonce}:${audience}`, 'utf8');
}

/** The answer a client sends: the raw signature (64 bytes; ES256 as IEEE P1363) as unpadded base64url. */
export function signChallenge(challenge: Pick<KeyChallenge, 'nonce'>, purpose: ChallengePurpose, audience: string, privateKey: KeyObject, alg: KeyAlgorithm): string {
  return encodeB64url(signRaw(alg, privateKey, challengeSigningInput(challenge, purpose, audience)));
}
