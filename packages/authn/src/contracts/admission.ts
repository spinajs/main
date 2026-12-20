import { InvalidOperation } from '@spinajs/exceptions';

import type { AuthnContext, ExternalSubject } from './credentials.js';

/**
 * What the admission learned about a sign-up; the store and the landing hook (K7) read it. An interface so a package
 * adds its own members: `declare module '@spinajs/authn/contracts' { interface ProvisionHints { … } }`.
 */
export interface ProvisionHints {
  readonly via: 'open' | 'company';
  /** Overrides authn.registration.landing for this sign-up. */
  readonly landing?: 'none' | 'personal-tenant';
}

/**
 * `provision: false` still allows a link by verified email to an existing account (Decision 3). `vouchesForEmail`: the
 * admission's own directory proves the address, so no sign-up code is mailed (Decision 5).
 */
export type AdmissionVerdict =
  | { readonly allow: true; readonly provision: boolean; readonly vouchesForEmail?: boolean; readonly hints?: ProvisionHints }
  | { readonly allow: false; readonly reason: string };

/**
 * Asked for every unlinked external subject before the core links it by verified email or provisions an account (K5).
 * The last registration wins: `DefaultExternalSubjectAdmission` by default.
 */
export abstract class ExternalSubjectAdmission {
  abstract admit(external: ExternalSubject, ctx: AuthnContext): Promise<AdmissionVerdict>;
  /** At boot, with the authn service's configuration: throw to refuse it, or log what cannot be honoured. */
  checkConfiguration?(configuration: { get<T>(path: string | string[]): T }): void | Promise<void>;
}

export type ProvisionRefusal = 'email_missing' | 'email_invalid' | 'email_taken' | 'email_unverified';

/** `IdentityStore.provision` refused the subject; the core answers the login as not linked and audits the reason. */
export class ProvisionRefused extends InvalidOperation {
  constructor(public readonly reason: ProvisionRefusal) {
    super(`provisioning refused: ${reason}`);
  }
}
