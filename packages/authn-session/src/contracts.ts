import { AsyncService } from '@spinajs/di';
import { AutoinjectService } from '@spinajs/configuration';
import { Exception, InvalidOperation } from '@spinajs/exceptions';
import './register-schema.js';
import type { IdentityRef, SessionHandle } from '@spinajs/authn/contracts';
import { jsonStringify } from '@spinajs/util';
import { DateTime } from 'luxon';
import { expirationEquals } from './match.js';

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

  /** Absolute expiration instant. `undefined` = never expires. */
  Expiration?: DateTime;

  /** Opaque to the store: SessionIssuer.set values plus the issuer's own entries (facts, pending steps). */
  Data: Map<string, unknown>;

  /** sha256(provider + '\0' + sid) of an external login with an IdP session id; indexed for deleteByExternalKey. */
  ExternalKey?: string;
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
   * Renews through applyRenewedExpiration, so a pending session is never extended; true when the expiration changed and was written.
   *
   * With `only` the session supplies that one entry of `Data`: the store puts it into the `Data` it holds, so a value another
   * request stored since the caller read the session stays. A store that ignores `only` writes the whole `Data`.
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

  public abstract truncate(): Promise<void>;

  /** Optional; the issuer calls it when the authn service boots, so a store that must not run in this deployment fails the boot. */
  public checkConfiguration?(booting: { get<T>(path: string | string[]): T }): Promise<void>;

  protected applyInitialExpiration(s: ISession): void {
    if (s.State === 'pending') {
      throw new InvalidOperation('A pending session must carry its own expiration (authn.session.pendingTtlSeconds)');
    }
    s.Expiration = this.Expiration.initial(s);
  }

  protected applyRenewedExpiration(s: ISession): void {
    if (s.State === 'pending') {
      return;
    }
    s.Expiration = this.Expiration.renew(s);
  }

  /**
   * touch for a store whose read and write are two steps. `read` answers null when the row is gone or cannot be read.
   * `write` says whether it wrote; with `only` it must write only when the row still is what `read` answered. A lost write
   * reads again. With `only` it ends once that entry changed since the first read: the other write of it counts as the later one.
   *
   * @throws SessionWriteConflict when the write was lost ten times in a row
   */
  protected async renewStored<R extends { session: ISession }>(view: ISession, only: string | undefined, read: () => Promise<R | null>, write: (stored: R, next: ISession) => Promise<boolean>): Promise<boolean> {
    let first: string | undefined;

    for (let round = 0; round < RENEWAL_ROUNDS; round++) {
      const stored = await read();
      if (!stored || stored.session.State !== view.State || this.isExpired(stored.session)) {
        return false;
      }

      // Another request may have renewed the session: with the old end the caller could take it for expired and delete it.
      view.Expiration = stored.session.Expiration;

      let data = view.Data;
      if (only !== undefined) {
        // As text: reading a DateTime fills its caches, so two equal ones can compare as different objects.
        const entry = jsonStringify([stored.session.Data.get(only)]);
        first ??= entry;
        if (entry !== first) {
          return false;
        }
        data = new Map(stored.session.Data).set(only, view.Data.get(only));
      }

      const next: ISession = { ...stored.session, Data: data };
      this.applyRenewedExpiration(next);
      if (await write(stored, next)) {
        view.Expiration = next.Expiration;
        return !expirationEquals(stored.session.Expiration, next.Expiration);
      }
    }

    throw new SessionWriteConflict(`Another write of the session came first ${RENEWAL_ROUNDS} times in a row`);
  }

  /** Public so SessionIssuer judges a row the way its store does. */
  public isExpired(s: ISession): boolean {
    return !!s.Expiration && s.Expiration <= DateTime.now();
  }
}
