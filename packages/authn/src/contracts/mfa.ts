import { randomBytes } from 'node:crypto';
import { AsyncService } from '@spinajs/di';
import { base32Encode, sha256 } from '@spinajs/util/crypto';
import type { AuthnContext, Credentials, IdentityRef } from './credentials.js';
import type { AuthnFacts, PrincipalRef } from './principal.js';
import type { SessionHandle } from './session.js';

/** TotpMfaStep in authn-totp; later WebAuthn, email code. */
export abstract class MfaStep {
  /**
   * e.g. 'totp'. 'recovery' is reserved: completeMfa's step for recovery codes. A step that checks the same factor as a
   * strategy is named as that strategy's `method`: the factor of a login is not accepted as its second factor.
   */
  abstract readonly name: string;
  /** True when the step keeps secrets (e.g. TOTP seeds); boot then requires `authn.mfa.encryptionKey.secret` outside development and test (A24). */
  readonly storesSecrets: boolean = false;
  abstract enrolled(id: IdentityRef): Promise<boolean>;
  /** Shown to the owner only. The caller requires fresh auth first (A10). */
  abstract beginEnrolment(id: IdentityRef): Promise<{ provisioning: string }>;
  /** Recovery codes are returned once, stored as SHA-256 and single use (A10). */
  abstract confirmEnrolment(id: IdentityRef, response: string): Promise<{ recoveryCodes?: readonly string[] }>;
  /** Takes a step code only, never a recovery code. Counts into the throttle via AuthnService (flow 'mfa'); a code (time step) is accepted once (A10). */
  abstract verify(id: IdentityRef, response: string): Promise<boolean>;
  /** For steps that issue recovery codes. Single use; counts into the throttle via AuthnService (flow 'mfa') (A10). */
  verifyRecovery?(id: IdentityRef, code: string): Promise<boolean>;
  /** /user/mfa/recovery-codes; the route requires fresh auth (A13). Returns the new codes once and voids the old ones (A10). */
  regenerateRecoveryCodes?(id: IdentityRef): Promise<readonly string[]>;
  /**
   * Owner: the caller checks fresh auth and a valid code or recovery code first.
   * Admin reset (target guard, A25) also lands here and never receives a secret (A10).
   */
  abstract disable(id: IdentityRef): Promise<void>;
  /**
   * Steps that deliver a code out of band (email) send it here, for a session of `id`: a pending login or a step-up
   * (POST /auth/mfa/challenge). Steps without it need no challenge. A step may resolve with what its own client needs
   * (WebAuthn's assertion options, served by the passkey routes); the route ignores it.
   */
  challenge?(id: IdentityRef, ctx: AuthnContext): Promise<unknown>;
}

/**
 * DefaultMfaPolicy: required when enrolled; 'force' makes enrolment mandatory. An AsyncService so an implementation can
 * check its setup and list its steps in `resolve()`; ConfiguredMfaPolicy lists those of `authn.mfa.steps`.
 */
export abstract class MfaPolicy extends AsyncService {
  /** The steps by name, in list order; login, completeMfa and the enrolment routes take them from the configured policy. */
  abstract steps(): Promise<ReadonlyMap<string, MfaStep>>;
  /** Names of the steps still to pass; empty: no MFA for this login. */
  abstract required(id: IdentityRef, facts: Pick<AuthnFacts, 'method' | 'strategy'>): Promise<readonly string[]>;
}

export type MfaBeginResult = { readonly ok: true; readonly provisioning: string } | { readonly ok: false; readonly code: 'no_session' | 'not_fresh' | 'enrolled' };
/** `enrolled`: already enrolled, another confirmation won, or the codes could not be issued; the owner regenerates the codes. */
export type MfaConfirmResult = { readonly ok: true; readonly recoveryCodes: readonly string[] } | { readonly ok: false; readonly code: 'no_session' | 'not_begun' | 'invalid_code' | 'enrolled' | 'throttled'; readonly retryAfterSeconds?: number };
export type MfaDisableResult = { readonly ok: true } | { readonly ok: false; readonly code: 'no_session' | 'not_fresh' | 'not_enrolled' | 'invalid_code' | 'throttled'; readonly retryAfterSeconds?: number };
export type MfaRegenerateResult = { readonly ok: true; readonly recoveryCodes: readonly string[] } | { readonly ok: false; readonly code: 'no_session' | 'not_fresh' | 'not_enrolled' };

/**
 * The owner's enrolment in one MFA step and the admin reset of it, behind the 3.0 enrolment routes and the admin
 * mfa-reset route; TotpService in authn-totp. The owner methods act on the identity of the restored session, never on
 * one the caller names; refusals are results, not exceptions.
 */
export abstract class MfaEnrolmentService {
  /** True while login asks for this service's step: `steps` (the configured MfaPolicy's) lists it and it can store its secrets. */
  abstract enabled(steps: Iterable<MfaStep>): boolean;
  /** Needs fresh auth or `reauth` (A13). */
  abstract begin(session: SessionHandle, ctx: AuthnContext, reauth?: Credentials): Promise<MfaBeginResult>;
  abstract confirm(session: SessionHandle, code: string, ctx: AuthnContext): Promise<MfaConfirmResult>;
  /** `code` is a step code or a recovery code; needs fresh auth or `reauth` (A13). */
  abstract disable(session: SessionHandle, code: string, ctx: AuthnContext, reauth?: Credentials): Promise<MfaDisableResult>;
  /** Needs fresh auth or `reauth` (A13). */
  abstract regenerateRecoveryCodes(session: SessionHandle, ctx: AuthnContext, reauth?: Credentials): Promise<MfaRegenerateResult>;
  /** The caller applies the target guard (A25) first; never returns a secret (SR-10). `reset`: an enrolment or a pending one existed. */
  abstract adminReset(actor: PrincipalRef, target: IdentityRef, ctx: AuthnContext): Promise<{ reset: boolean }>;
}

/**
 * Enrolment marks of steps that keep no secret of their own (the email code): whether an identity enrolled in a step. authn-orm
 * keeps them in `authn_mfa`, so MfaEnrolments sees them too.
 */
export abstract class MfaEnrolmentMarks {
  abstract has(id: IdentityRef, step: string): Promise<boolean>;
  /** False when the identity is marked already. */
  abstract mark(id: IdentityRef, step: string): Promise<boolean>;
  abstract unmark(id: IdentityRef, step: string): Promise<void>;
}

/** One MFA step of an identity as stored. */
export interface MfaRecord {
  /** Cipher text exactly as `put` was given it; a store never encrypts or decrypts. */
  readonly secretEnc: string;
  readonly keyId: string;
  readonly confirmedAt: Date | null;
  /** The last accepted time step. */
  readonly lastStep: number | null;
  readonly createdAt: Date;
}

/** The secrets and recovery codes of MFA steps, by identity and step name; DbMfaStore in authn-orm. */
export abstract class MfaSecretStore {
  abstract get(id: IdentityRef, step: string): Promise<MfaRecord | null>;
  /**
   * Inserts the step, or replaces it while unconfirmed: unconfirmed, no accepted time step, created now; true.
   * Never overwrites a confirmed step: false means a confirmed row exists and nothing changed.
   */
  abstract put(id: IdentityRef, step: string, secretEnc: string, keyId: string): Promise<boolean>;
  /**
   * Confirms, now, an unconfirmed step that holds `expectedSecretEnc`. True only for the call that made this change;
   * atomic, one conditional write.
   */
  abstract confirm(id: IdentityRef, step: string, expectedSecretEnc: string): Promise<boolean>;
  /** True once per time step, never for a step at or below the last accepted one; false without a row. */
  abstract acceptStep(id: IdentityRef, step: string, timeStep: number): Promise<boolean>;
  abstract remove(id: IdentityRef, step: string): Promise<void>;
  /** Voids the old set and stores SHA-256 hex of each code; empty or repeated codes throw. */
  abstract replaceRecoveryCodes(id: IdentityRef, rawCodes: readonly string[]): Promise<void>;
  /** Single use: true for exactly one caller. */
  abstract redeemRecoveryCode(id: IdentityRef, raw: string): Promise<boolean>;
  /** Unused codes. */
  abstract countRecoveryCodes(id: IdentityRef): Promise<number>;
  abstract removeRecoveryCodes(id: IdentityRef): Promise<void>;
}

/** 80 bits: the floor for codes stored as unsalted SHA-256. */
const RECOVERY_CODE_BYTES = 10;
const RECOVERY_CODE = /^[A-Z2-7]{16}$/;

/** Upper case without dashes and ASCII whitespace; null unless exactly 16 base32 characters remain. */
function normalisedRecoveryCode(typed: unknown): string | null {
  // Non-ASCII is refused before upper-casing, which would turn 'ß' into 'SS' and 'ı' into 'I'.
  if (typeof typed !== 'string' || !/^[\x20-\x7E\t\n\r]*$/.test(typed)) return null;
  const code = typed.toUpperCase().replace(/[-\s]/g, '');
  return RECOVERY_CODE.test(code) ? code : null;
}

/**
 * The recovery codes of an identity, one set that every MFA step shares; DbRecoveryCodeStore in authn-orm. A code is 16
 * base32 characters, shown as `XXXX-XXXX-XXXX-XXXX`. A store sees only the SHA-256 hex of a code.
 */
export abstract class RecoveryCodeStore {
  /** Voids the old set and returns `count` new codes, once, in the shown form. */
  async issue(id: IdentityRef, count: number): Promise<readonly string[]> {
    const codes = new Set<string>();
    while (codes.size < count) codes.add(base32Encode(randomBytes(RECOVERY_CODE_BYTES)));
    await this.replace(id, [...codes].map((code) => sha256(code)));
    return Object.freeze([...codes].map((code) => code.replace(/(.{4})(?=.)/g, '$1-')));
  }

  /** Takes a code as its owner types it. Single use: true for exactly one caller. */
  async redeem(id: IdentityRef, code: string): Promise<boolean> {
    const normalised = normalisedRecoveryCode(code);
    return normalised !== null && this.spend(id, sha256(normalised));
  }

  /** Leaves the identity without codes. */
  abstract remove(id: IdentityRef): Promise<void>;
  /** All or nothing: the old set stays when the new one cannot be stored. */
  protected abstract replace(id: IdentityRef, hashes: readonly string[]): Promise<void>;
  /** Marks an unused code of the identity used, in one conditional write. */
  protected abstract spend(id: IdentityRef, hash: string): Promise<boolean>;
}
