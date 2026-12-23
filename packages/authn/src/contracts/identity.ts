import type { ProvisionHints } from './admission.js';
import type { AuthnContext, ExternalSubject, IdentityRef } from './credentials.js';

export interface IdentityStatus {
  readonly exists: boolean;
  readonly active: boolean;
  readonly banned: boolean;
  readonly deleted: boolean;
  readonly invitePending?: boolean;
  /** undefined: the store does not track it. */
  readonly addressVerified?: boolean;
}

/** Implemented by @spinajs/users. */
export abstract class IdentityAddressVerifier {
  /**
   * Idempotent: an address verified earlier keeps its first time. `address` is the one the secret proved: write nothing when
   * the identity holds another by now, in the same statement that writes the mark. Without it any address is marked.
   */
  abstract markVerified(id: IdentityRef, at: Date, address?: string): Promise<void>;
}

/**
 * Implemented by @spinajs/users. The address an identity asked to move to: authn-local mails it a secret, and the identity
 * moves to it only when that secret is redeemed.
 */
export abstract class IdentityAddressChange {
  /** The address waiting for confirmation, or null. */
  abstract pending(id: IdentityRef): Promise<string | null>;
  /**
   * Moves the identity to `address` if it is still the pending one, as verified at `at`. False for every refusal: another or no
   * pending address, an address taken meanwhile, a hook of the store. The caller answers them alike.
   */
  abstract confirm(id: IdentityRef, address: string, at: Date): Promise<boolean>;
}

/** Implemented by @spinajs/users. Absent: the registration route answers 404. */
export abstract class IdentityRegistrar {
  /**
   * Creates an account for a stranger; the caller applies the password policy first. A login or an email that is taken answers
   * `exists` with the account that holds it, so the caller can tell its owner without telling the stranger (A35).
   */
  abstract register(
    data: { readonly login: string; readonly email: string; readonly password: string },
    ctx: AuthnContext,
  ): Promise<{ readonly status: 'created'; readonly id: IdentityRef } | { readonly status: 'exists'; readonly id: IdentityRef }>;
}

/** Implemented by @spinajs/users. */
export abstract class IdentityStore {
  /** Email or login name. */
  abstract findByLogin(login: string): Promise<IdentityRef | null>;
  abstract status(id: IdentityRef): Promise<IdentityStatus>;
  /** For mails and audit. */
  abstract display(id: IdentityRef): Promise<{ email?: string; name?: string }>;
  /**
   * JIT provisioning (K6). An interactive strategy calls `provision(external, hints)` only when `authn.registration`
   * admits sign-up, the admission said `provision` and the address is vouched for. A bearer strategy calls
   * `provision(external)` under `authn.linking.jit` alone, without hints and without a verified address: check what you
   * require yourself and throw `ProvisionRefused` for a subject you will not create.
   */
  provision?(external: ExternalSubject, hints?: ProvisionHints): Promise<IdentityRef>;
}

/** Implemented by @spinajs/users. */
export abstract class PasswordCredentialStore {
  /** The stored hash, or null when the identity has no password. */
  abstract get(id: IdentityRef): Promise<string | null>;
  /**
   * Stores the hash, never a raw password: hashing is the strategy's job (A03). With `expected`, writes only when the stored
   * value is still `expected` (null: no password stored), as one atomic compare-and-set in the store, and answers whether it
   * wrote: a mismatch answers false and does not throw. With `expected` undefined or omitted, writes unconditionally and
   * answers true.
   */
  abstract set(id: IdentityRef, hash: string, expected?: string | null): Promise<boolean>;
}
