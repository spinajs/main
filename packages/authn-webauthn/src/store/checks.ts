import { InvalidArgument } from '@spinajs/exceptions';
import { isValidDate } from '@spinajs/util';
import { identityKey } from '@spinajs/authn-orm/identity';

import type { WebAuthnCredential } from '../contracts.js';
import type { WebAuthnCeremony, WebAuthnChallenge } from '../challenge.js';

/** WebAuthn caps credential ids at 1023 bytes, which base64url spells in 1364 characters. */
export const CREDENTIAL_ID_MAX = 1364;
export const NAME_MAX = 64;

const BASE64URL = /^[A-Za-z0-9_-]+$/;

export const isCredentialIdText = (v: unknown, max = CREDENTIAL_ID_MAX): v is string => typeof v === 'string' && v !== '' && v.length <= max && BASE64URL.test(v);

export function checkedCredentialId(value: unknown): string {
  if (!isCredentialIdText(value)) {
    throw new InvalidArgument('a WebAuthn credential id is base64url of at most 1023 bytes');
  }
  return value;
}

export function checkedCounter(value: unknown, what: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > 0xffffffff) throw new InvalidArgument(`${what}: a signature counter is an unsigned 32-bit integer`);
  return value as number;
}

/** The credential as a store accepts it; anything malformed throws `InvalidArgument`. */
export function checkedCredential(c: WebAuthnCredential): WebAuthnCredential {
  checkedCredentialId(c?.credentialId);
  identityKey(c.identity);
  if (!(c.publicKey instanceof Uint8Array) || c.publicKey.length === 0) throw new InvalidArgument('a WebAuthn credential needs its public key');
  checkedCounter(c.counter, 'counter');
  if (!isValidDate(c.createdAt)) throw new InvalidArgument('a WebAuthn credential needs a valid createdAt');
  if (c.name !== undefined && (typeof c.name !== 'string' || [...c.name].length > NAME_MAX)) throw new InvalidArgument(`a WebAuthn credential name is at most ${NAME_MAX} characters`);
  return c;
}

/** Longer ids than `WebAuthnCeremonyService` draws are never looked up. */
export const CHALLENGE_ID_MAX = 64;

const PURPOSES: ReadonlySet<string> = new Set<WebAuthnCeremony>(['register', 'login', 'mfa']);

/** The challenge as a store accepts it; anything malformed throws `InvalidArgument`. */
export function checkedChallenge(c: WebAuthnChallenge): WebAuthnChallenge {
  if (typeof c?.id !== 'string' || c.id === '' || c.id.length > CHALLENGE_ID_MAX) throw new InvalidArgument(`a WebAuthn challenge needs an id of at most ${CHALLENGE_ID_MAX} characters`);
  if (typeof c.challenge !== 'string' || c.challenge === '' || c.challenge.length > 128) throw new InvalidArgument('a WebAuthn challenge needs its challenge value');
  if (!PURPOSES.has(c.purpose)) throw new InvalidArgument('a WebAuthn challenge is for register, login or mfa');
  if (c.identity !== undefined) identityKey(c.identity);
  if (!isValidDate(c.expiresAt)) throw new InvalidArgument('a WebAuthn challenge needs a valid expiresAt');
  return c;
}
