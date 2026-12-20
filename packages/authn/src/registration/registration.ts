import { isPlainObject } from '@spinajs/util';

import type { ExternalSubject } from '../contracts/credentials.js';

export type RegistrationMode = 'company' | 'open';

export interface EffectiveRegistration {
  /** Empty: sign-up is closed. */
  readonly modes: ReadonlySet<RegistrationMode>;
  readonly landing: 'none' | 'personal-tenant';
  /** No mode is set and the deprecated authn.linking.jit stands for 'open'. */
  readonly fromLinkingJit: boolean;
  /** A mode is set and authn.linking.jit is on next to it, without effect. */
  readonly linkingJitIgnored: boolean;
}

// Both name the bearer rule (Decision 9): a non-interactive strategy keeps reading authn.linking.jit itself.
export const LINKING_JIT_DEPRECATED =
  "authn.linking.jit is deprecated as the sign-up switch of interactive providers: set authn.registration.mode to 'open' (it is read as 'open' until then); non-interactive strategies (JWT bearer) keep reading authn.linking.jit";
export const LINKING_JIT_IGNORED =
  'authn.linking.jit is ignored for provider sign-up: authn.registration.mode decides who may sign up; non-interactive strategies (JWT bearer) still read it';
export const COMPANY_MODE_UNKNOWN = "authn.registration.mode 'company' admits no sign-up: no ExternalSubjectAdmission knows company directories, so it behaves as 'closed'";

const isMode = (m: unknown): m is RegistrationMode => m === 'company' || m === 'open';

/** `authn.registration` with the deprecated `authn.linking.jit` applied (Decision 1). Only known names and `true` count: a value set at runtime never met the schema. */
export function registrationOf(registration: unknown, linking: unknown): EffectiveRegistration {
  const r = isPlainObject(registration) ? registration : {};
  const jit = isPlainObject(linking) && linking.jit === true;
  const landing = r.landing === 'personal-tenant' ? 'personal-tenant' : 'none';
  if (r.mode === undefined) return { modes: new Set<RegistrationMode>(jit ? ['open'] : []), landing, fromLinkingJit: jit, linkingJitIgnored: false };
  const listed: unknown[] = Array.isArray(r.mode) ? r.mode : [r.mode];
  return { modes: new Set(listed.filter(isMode)), landing, fromLinkingJit: false, linkingJitIgnored: jit };
}

/** The display name the provider reported: `ExternalSubject` carries it only among the raw claims. */
export function externalName(external: ExternalSubject): string | undefined {
  const name = external.claims?.name;
  return typeof name === 'string' && name.trim() !== '' ? name.trim() : undefined;
}
