import type { IdentityRef } from './credentials.js';
import type { CredentialAdminAction } from './hooks.js';
import type { Principal } from './principal.js';

/** `not_found` answers 404, the others 403. */
export type CredentialAdminRefusal = 'forbidden' | 'protected_role' | 'escalation' | 'not_found';
export type CredentialAdminVerdict = { readonly ok: true } | { readonly ok: false; readonly code: CredentialAdminRefusal };

export const CREDENTIAL_ADMIN_REFUSALS: ReadonlySet<string> = new Set<CredentialAdminRefusal>(['forbidden', 'protected_role', 'escalation', 'not_found']);

/**
 * Who may administer whose credentials. AuthnCredentialAdminService asks it before the hooks of `authn.admin.credentials`;
 * users registers AuthzCredentialAdminRule with authz. Every registered rule must admit an action, so a second rule only
 * narrows. Without a rule nobody may act, and the credential admin routes of authn-http are off (404).
 */
export abstract class CredentialAdminRule {
  /** Any answer but `ok: true` refuses. `not_found` is for a target the rule does not know: it answers as an id that names no user. */
  abstract allowed(actor: Principal, target: IdentityRef, action: CredentialAdminAction): Promise<CredentialAdminVerdict>;
}
