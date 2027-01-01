import { AsyncService } from '@spinajs/di';
import { AutoinjectService } from '@spinajs/configuration';
import { Exception, InvalidOperation, NotSupported } from '@spinajs/exceptions';
import './register-schema.js';
import type { IdentityRef, SessionHandle } from '@spinajs/authn/contracts';
import { jsonStringify, sameInstant } from '@spinajs/util';
import { DateTime } from 'luxon';

export interface ISession {
  /** Storage key: sha256(raw id) as hex. Raw ids never reach a store. */
  SessionId: string;

  /** Owner; while impersonating, the target. Indexed. */
  Subject: IdentityRef;

  /** Set while impersonating. Indexed, so revoking the impersonator reaches the session (SR-06). */
  Impersonator?: IdentityRef;

  /**
   * A pending (pre-MFA) session yields no principal; SessionIssuer sets its
   * Expiration to issue + authn.session.pendingTtlSeconds and stores never extend it (A09).
   */
  State: SessionHandle['state'];

  Creation: DateTime;

  /** Absolute expiration instant. `undefined` = never expires; a pending session without one (absent or null) counts as expired. */
  Expiration?: DateTime;

  /** Opaque to the store: SessionIssuer.set values plus the issuer's own entries (facts, pending steps). */
  Data: Map<string, unknown>;

  /** sha256(provider + '\0' + sid) of an external login with an IdP session id; indexed for deleteByExternalKey. */
  ExternalKey?: string;

  /** The tenant id the session is bound to (`AuthnFacts.tenant`), never '*'; indexed for deleteByTenant. */
  Tenant?: string;
}

/**
 * Session expiration strategy, resolved by service name at
 * `authn.session.expiration.service`. Units for all shipped strategies are MINUTES.
 */
export abstract class SessionExpirationProvider {
  /** `undefined` = never expires. */
  public abstract initial(session: ISession): DateTime | undefined;

  public abstract renew(session: ISession): DateTime | undefined;
}

const readable = (at: unknown): at is DateTime => DateTime.isDateTime(at) && at.isValid;

// Stores write an invalid DateTime as their "no expiry" (SQL NULL, an absent field), so what they get must be a real
// instant; the epoch has passed and every store reads it back as expired.
const PASSED = DateTime.fromMillis(0, { zone: 'utc' });

function storable(s: ISession, strategy: (s: ISession) => DateTime | undefined): DateTime | undefined {
  if (!readable(s.Creation)) {
    return PASSED;
  }
  const at = strategy(s);
  return at === undefined || readable(at) ? at : PASSED;
}

const RENEWAL_ROUNDS = 10;

/** `SessionProvider.touch` gave up: other writes of the session came first each time. Nothing was stored. */
export class SessionWriteConflict extends Exception {}

/** Storage only: SessionIssuer hashes ids; a store keys rows by whatever SessionId it gets. */
export abstract class SessionProvider<T extends ISession = ISession> extends AsyncService {
  /** Shared by every store so expiration means the same everywhere. */
  @AutoinjectService('authn.session.expiration', SessionExpirationProvider)
  protected Expiration!: SessionExpirationProvider;

  /** Takes a storage key. Missing or expired ⇒ null: an expired row is absent. */
  public abstract restore(sessionId: string): Promise<T | null>;

  /** Upsert. Persists `Expiration` verbatim; only a session without one gets the initial expiration. */
  public abstract save(session: ISession): Promise<void>;

  /**
   * Renews the STORED row through applyRenewedExpiration: the caller's view supplies only `Data` (and the key and
   * `State` it is matched on); its `Expiration` and `Creation` are never read. A pending session is never extended;
   * true when the stored expiration changed.
   *
   * With `only` the view, which must hold that entry, supplies nothing else: the store puts the entry into the `Data` it
   * holds, so a value another request stored since the caller read the session stays. A store that ignores `only` loses it.
   */
  public abstract touch(session: ISession, only?: string): Promise<boolean>;

  /** True only when this call removed the row: one atomic store operation, so parallel deletes of one key yield one true. */
  public abstract delete(sessionId: string): Promise<boolean>;

  /**
   * Deletes the subject's sessions and returns how many. With includeImpersonations
   * also the sessions whose impersonator is the subject (SR-06). `except` is a
   * storage key.
   */
  public abstract deleteBySubject(subject: IdentityRef, opts?: { includeImpersonations?: boolean; except?: string }): Promise<number>;

  /** Live sessions only: expired rows are left out. Same matching as deleteBySubject. */
  public abstract listBySubject(subject: IdentityRef, opts?: { includeImpersonations?: boolean }): Promise<T[]>;

  /** `externalKey` is sha256(provider + '\0' + sid), written by save when facts.external.sid is set. Counts live rows only. */
  public abstract deleteByExternalKey(externalKey: string): Promise<number>;

  /**
   * Deletes the sessions bound to `tenant` and returns how many live ones it removed; a store rejects a `tenant` that is not
   * text with InvalidArgument. Concrete so a store of another package keeps compiling; it rejects.
   */
  public deleteByTenant(_tenant: string): Promise<number> {
    return Promise.reject(new NotSupported(`${this.constructor.name} cannot delete the sessions of a tenant; the deletion of a tenant stops until its store can`));
  }

  public abstract truncate(): Promise<void>;

  /** Optional; the issuer calls it when the authn service boots, so a store that must not run in this deployment fails the boot. */
  public checkConfiguration?(booting: { get<T>(path: string | string[]): T }): Promise<void>;

  protected applyInitialExpiration(s: ISession): void {
    if (s.Expiration !== undefined) {
      return;
    }
    if (s.State === 'pending') {
      throw new InvalidOperation('A pending session must carry its own expiration (authn.session.pendingTtlSeconds)');
    }
    s.Expiration = storable(s, (x) => this.Expiration.initial(x));
  }

  protected applyRenewedExpiration(s: ISession): void {
    if (s.State === 'pending') {
      return;
    }
    s.Expiration = storable(s, (x) => this.Expiration.renew(x) ?? this.Expiration.initial(x));
  }

  /** What touch writes for the row `stored`; null when that row may not be renewed for this view. */
  protected renewalOf(stored: ISession | null, view: ISession, only?: string): ISession | null {
    if (!stored || stored.State !== view.State || this.isExpired(stored)) {
      return null;
    }
    const data = only === undefined ? new Map(view.Data) : new Map(stored.Data).set(only, view.Data.get(only));
    const next: ISession = { ...stored, Data: data };
    this.applyRenewedExpiration(next);
    return next;
  }

  /**
   * touch for a store whose read and write are two steps. `read` answers null when the row is gone, cannot be read, or
   * would be refused by `write` for another reason than a change since. `write` writes only when the row still is what
   * `read` answered and says whether it did; a lost write reads again. With `only` it ends once that entry changed since
   * the first read: the other write of it counts as the later one.
   *
   * @throws SessionWriteConflict when another write came first ten times in a row
   */
  protected async renewStored<R extends { session: ISession }>(view: ISession, only: string | undefined, read: () => Promise<R | null>, write: (stored: R, next: ISession) => Promise<boolean>): Promise<boolean> {
    let first: string | undefined;

    for (let round = 0; round < RENEWAL_ROUNDS; round++) {
      const stored = await read();
      const next = this.renewalOf(stored?.session ?? null, view, only);
      if (!stored || !next) {
        return false;
      }

      if (round > 0 && next.State === 'active') {
        // Another request may have renewed the session: with the old end the caller could take it for expired and delete it.
        view.Expiration = stored.session.Expiration;
      }

      if (only !== undefined) {
        // As text: reading a DateTime fills its caches, so two equal ones can compare as different objects.
        const entry = jsonStringify([stored.session.Data.get(only)]);
        first ??= entry;
        if (entry !== first) {
          return false;
        }
      }

      if (await write(stored, next)) {
        if (next.State === 'active') {
          view.Expiration = next.Expiration;
        }
        return !sameInstant(stored.session.Expiration, next.Expiration);
      }
    }

    throw new SessionWriteConflict(`Another write of the session came first ${RENEWAL_ROUNDS} times in a row`);
  }

  /**
   * Public so SessionIssuer judges a row the way its store does. An unreadable Creation or Expiration counts as passed.
   * Only an active row may lack an Expiration: a pending one without it is expired, since one MFA code would turn it into
   * an aal2 session and the issuer never stores one without its TTL.
   */
  public isExpired(s: ISession): boolean {
    if (!readable(s.Creation)) {
      return true;
    }
    if (!s.Expiration) {
      return s.State !== 'active';
    }
    return !readable(s.Expiration) || s.Expiration <= DateTime.now();
  }

  /** Whether `touch` would move the expiry of `s` by `thresholdMs` or more, or back at all; it writes nothing. */
  public renewalMoves(s: ISession, thresholdMs: number): boolean {
    const next = this.Expiration.renew(s);
    const current = s.Expiration;
    if (!next || !current) {
      return next !== current;
    }
    const delta = next.toMillis() - current.toMillis();
    // An expiry that moves back (a lowered maxLifetime) or turns unreadable (delta NaN) is due at once, so the session is seen to expire.
    return !(delta >= 0 && delta < thresholdMs);
  }
}
