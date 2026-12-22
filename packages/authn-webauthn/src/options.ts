import { InvalidOption } from '@spinajs/exceptions';
import { isIntInRange, isNonEmptyString } from '@spinajs/util';

/** `authn.webauthn`, as the schema validates and defaults it. */
export interface WebAuthnOptions {
  readonly rpId: string;
  readonly rpName: string;
  readonly origins: readonly string[];
  readonly userVerification: 'required' | 'preferred' | 'discouraged';
  readonly challengeTtlSeconds: number;
  readonly recoveryCodes: number;
  /** Cap on stored anonymous login challenges; absent: none. */
  readonly challenges?: { readonly maxRows: number };
}

// The schema is the gate; this floor holds for values that never went through it (deps.options, a runtime Configuration.set).
export function assertWebAuthnOptions(o: WebAuthnOptions | undefined): WebAuthnOptions {
  const ok =
    !!o &&
    isNonEmptyString(o.rpId) &&
    isNonEmptyString(o.rpName) &&
    Array.isArray(o.origins) &&
    o.origins.every(isNonEmptyString) &&
    ['required', 'preferred', 'discouraged'].includes(o.userVerification) &&
    isIntInRange(o.challengeTtlSeconds, 1, 3600) &&
    isIntInRange(o.recoveryCodes, 0, 100) &&
    (o.challenges === undefined || isIntInRange(o.challenges.maxRows, 1, 16_000_000));
  if (!ok) throw new InvalidOption('authn.webauthn: rpId, rpName, origins, userVerification, challengeTtlSeconds, recoveryCodes or challenges.maxRows is missing or out of range');
  return o;
}
