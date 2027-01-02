import { AuthenticationFailed } from '@spinajs/exceptions';

import type { AuthnContext, IdentityRef } from './credentials.js';
import type { AuthnFacts } from './principal.js';
import type { Session } from './session-state.js';

export interface SessionHandle {
  /** Raw id; lives only in memory and the cookie. */
  readonly id: string;
  readonly state: 'pending' | 'active';
}

/** What `SessionIssuer.reissue` may change in the facts of an active session; it never lowers the assurance. */
export interface SessionFactsChange {
  readonly assurance?: 'aal2';
  readonly mfa?: readonly string[];
  readonly authenticatedAt?: Date;
  /** Only after a step was verified. */
  readonly mfaAt?: Date;
}

/** The session of a call has ended meanwhile: a logout, a ban or its expiry. `@spinajs/http` answers 401. */
export class SessionEnded extends AuthenticationFailed {
  public static readonly problemFields = ['error'];

  public readonly error = 'unauthenticated';

  constructor() {
    super('the session has ended');
  }
}

export interface SessionIssueOptions {
  readonly pending?: { readonly steps: readonly string[] };
  readonly client?: Pick<AuthnContext, 'ip' | 'userAgent'>;
}

/** A row of `SessionIssuer.list`. */
export interface ListedSession {
  handle: string;
  createdAt: Date;
  lastSeenAt: Date;
  ip?: string;
  userAgent?: string;
  /** Set on the row of the handle `list` was asked with. */
  current?: boolean;
}

/**
 * Implemented by @spinajs/authn-session. `rotate`, `elevate`, `reissue` and `set` throw `SessionEnded` for a session
 * that no longer exists.
 */
export abstract class SessionIssuer {
  /**
   * With `pending`: a pre-MFA session that yields no principal and expires after authn.session.pendingTtlSeconds (A09).
   * Impersonation start and end each issue a NEW session (start: for the target, with facts.impersonator, stored as its
   * Impersonator; end: for the impersonator) and revoke the old one, so the id rotates and `set` never switches identities.
   * `client` is who asked for the session: its address and browser are stored with it, for `list`.
   */
  abstract issue(identity: IdentityRef, facts: AuthnFacts, opts?: SessionIssueOptions): Promise<SessionHandle>;
  /**
   * Looks the session up by sha256(rawId) (A07), so a stored hash never works as an id (SR-18). Every call answers a new
   * instance of the class registered as Session; null, never a rejection, for an unknown or expired session and for an id
   * that is not a non-empty string.
   */
  abstract restore(rawId: string): Promise<Session | null>;
  /** `restore` for a check that is no user activity: it neither extends the session nor records that it was seen. */
  abstract peek(rawId: string): Promise<Session | null>;
  /** New id, same data (fixation). */
  abstract rotate(h: SessionHandle): Promise<SessionHandle>;
  /** pending → active, aal2; rotates. Refuses an active session, whose facts only `reissue` changes. */
  abstract elevate(h: SessionHandle, facts: Partial<AuthnFacts>): Promise<SessionHandle>;
  /**
   * Active sessions only: moves the row to a fresh id with `change` merged into its facts; data, subject, impersonator,
   * creation and expiry are kept. Refuses a pending session. As with `rotate`, a revocation that lands during the move
   * stays in force, and of parallel reissues of one session exactly one succeeds.
   */
  abstract reissue(h: SessionHandle, change: SessionFactsChange): Promise<SessionHandle>;
  /** Holds ActiveRole and the impersonation block. Never changes the subject, impersonator or state: the issuer refuses its reserved keys. */
  abstract set(h: SessionHandle, key: string, value: unknown): Promise<void>;
  /** True only for the call that ended the session, so of parallel revokes of one session exactly one gets true. */
  abstract revoke(h: SessionHandle): Promise<boolean>;
  /** Returns the count. includeImpersonations also ends sessions in which the subject is the impersonator (SR-06, A08, A20). */
  abstract revokeAll(subject: IdentityRef, opts?: { except?: SessionHandle; includeImpersonations?: boolean }): Promise<number>;
  /**
   * Serves DELETE /user/sessions/:handle (§22.11). Owner-bound: ends only a session whose subject is `subject` (not one it
   * impersonates from) and whose listed handle equals `handle`; false otherwise (no IDOR). `handle` is the hashed handle of `list`.
   */
  abstract revokeHandle(subject: IdentityRef, handle: string): Promise<boolean>;
  /**
   * `current` marks the row of that handle.
   * Includes sessions in which someone impersonates `subject`: they act as it, so it may see and revoke them,
   * and it sees the impersonator's ip and userAgent.
   * Each `handle` is a one-way value derived from the storage key with domain separation, never the storage key or the raw id;
   * it equals AuthnFacts.sessionHandle and AuthnEvent.session.
   */
  abstract list(subject: IdentityRef, opts?: { current?: SessionHandle }): Promise<readonly ListedSession[]>;
  /** Ends every session issued from `provider` with IdP session id `sid` (AuthnFacts.external); returns the count. */
  abstract revokeByExternal(provider: string, sid: string): Promise<number>;
  /**
   * For the deletion of a tenant: ends every session bound to it, also outside the tenant scope of the call, and returns the count.
   * InvalidArgument for '*' and for an empty value. An issuer that binds no session to a tenant rejects, which stops
   * the deletion; an answer of 0 says that none is left.
   */
  abstract revokeTenant(tenant: string): Promise<number>;
}
