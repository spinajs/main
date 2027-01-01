import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { encodeB64url } from '@spinajs/util/crypto';
import { isPlainObject } from '@spinajs/util';

import { isCredentialIdText } from './store/checks.js';

/** The WebAuthn user handle of an identity: the UTF-8 bytes of its id, as base64url. */
export const userHandleOf = (id: IdentityRef): string => encodeB64url(id.id);

/** A browser response with the members every ceremony needs; anything else is no response at all. */
function credentialJson(v: unknown): (Record<string, unknown> & { id: string; response: Record<string, unknown> }) | null {
  if (!isPlainObject(v) || !isCredentialIdText(v.id) || v.type !== 'public-key' || !isPlainObject(v.response)) return null;
  return v as Record<string, unknown> & { id: string; response: Record<string, unknown> };
}

/** A registration response, or null when it is not one. */
export function registrationJson(v: unknown): RegistrationResponseJSON | null {
  const c = credentialJson(v);
  return c && typeof c.response.clientDataJSON === 'string' && typeof c.response.attestationObject === 'string' ? (c as unknown as RegistrationResponseJSON) : null;
}

/** An assertion response, or null when it is not one. */
export function assertionJson(v: unknown): AuthenticationResponseJSON | null {
  const c = credentialJson(v);
  return c && typeof c.response.clientDataJSON === 'string' && typeof c.response.authenticatorData === 'string' && typeof c.response.signature === 'string' ? (c as unknown as AuthenticationResponseJSON) : null;
}
