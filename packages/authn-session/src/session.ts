import { DateTime } from 'luxon';
import { Injectable, NewInstance } from '@spinajs/di';
import type { IdentityRef, SessionHandle } from '@spinajs/authn/contracts';
import { authnAppEnv } from '@spinajs/authn/env';
import { isDevOrTestEnv } from '@spinajs/configuration-common';
import { InvalidOption } from '@spinajs/exceptions';
import { SessionProvider } from './contracts.js';
import type { ISession } from './contracts.js';
import { _check_arg, _is_string, sameInstant } from '@spinajs/util';
import { belongsTo } from './match.js';

/**
 * A stored session row. `SessionId` is the storage key the issuer gives it
 * (sha256 of the raw id); it has no default, so a raw-looking id can never
 * reach a store by accident.
 */
@NewInstance()
export class UserSession implements ISession {
  public SessionId!: string;

  public Subject!: IdentityRef;

  public Impersonator?: IdentityRef;

  public State: SessionHandle['state'] = 'active';

  public Creation: DateTime = DateTime.now();

  /** `undefined` = never expires; set by the store through the configured strategy. */
  public Expiration: DateTime | undefined = undefined;

  public Data: Map<string, unknown> = new Map();

  public ExternalKey?: string;

  public Tenant?: string;

  constructor(session?: Partial<ISession>) {
    if (session) {
      Object.assign(this, session);
    }
  }
}

const SWEEP_EVERY = 256;

/** Keeps the session's class and fields; the Data map is new, its values keep their identity. */
function copyOf(session: ISession): ISession {
  const prototype = Object.getPrototypeOf(session) as object | null;
  return Object.assign(Object.create(prototype) as object, session, { Data: new Map(session.Data) });
}

/**
 * Simple session storage in memory, for testing or a single instance.
 * Keeps copies of the sessions it is given and hands out copies (no serialization), so a caller's change reaches
 * a row only through save or touch.
 */
@Injectable(SessionProvider)
export class MemorySessionStore extends SessionProvider<ISession> {
  protected Sessions: Map<string, ISession> = new Map<string, ISession>();

  private saves = 0;

  public async restore(sessionId: string): Promise<ISession | null> {
    const session = this.Sessions.get(sessionId);
    if (!session) {
      return null;
    }

    if (this.isExpired(session)) {
      this.Sessions.delete(sessionId);
      return null;
    }

    return copyOf(session);
  }

  public async save(session: ISession): Promise<void> {
    // Only a brand-new session gets its initial expiration; a scheduled one is kept verbatim (B3).
    if (session.Expiration === undefined) {
      this.applyInitialExpiration(session);
    }

    this.Sessions.set(session.SessionId, copyOf(session));

    // An abandoned session is never restored again, so restore alone would never drop it.
    this.saves += 1;
    if (this.saves % SWEEP_EVERY === 0) {
      for (const [key, row] of this.Sessions) {
        if (this.isExpired(row)) {
          this.Sessions.delete(key);
        }
      }
    }
  }

  /**
   * Update-only: writes Data, and for an active row the Expiration renewed from the STORED row, onto a row that
   * still exists, is live and is stored in the caller's State (SR-07), never re-creates a deleted one; the row
   * keeps its own identity fields.
   */
  public async touch(session: ISession): Promise<boolean> {
    const stored = this.Sessions.get(session.SessionId);
    if (!stored || this.isExpired(stored) || stored.State !== session.State) {
      return false;
    }

    stored.Data = new Map(session.Data);
    // A pending row keeps the expiration the issuer gave it (A09), whatever the view carries.
    if (stored.State === 'pending') {
      return false;
    }

    const renewed = new UserSession({ ...stored, Data: session.Data });
    this.applyRenewedExpiration(renewed);
    const changed = !sameInstant(stored.Expiration, renewed.Expiration);
    stored.Expiration = renewed.Expiration;
    session.Expiration = renewed.Expiration;
    return changed;
  }

  public async delete(sessionId: string): Promise<boolean> {
    return this.Sessions.delete(sessionId);
  }

  public async deleteBySubject(subject: IdentityRef, opts?: { includeImpersonations?: boolean; except?: string }): Promise<number> {
    let count = 0;
    for (const [key, session] of [...this.Sessions.entries()]) {
      if (key !== opts?.except && belongsTo(session, subject, opts?.includeImpersonations)) {
        this.Sessions.delete(key);
        if (!this.isExpired(session)) {
          count++;
        }
      }
    }
    return count;
  }

  public async listBySubject(subject: IdentityRef, opts?: { includeImpersonations?: boolean }): Promise<ISession[]> {
    return [...this.Sessions.values()].filter((s) => !this.isExpired(s) && belongsTo(s, subject, opts?.includeImpersonations)).map(copyOf);
  }

  public async deleteByExternalKey(externalKey: string): Promise<number> {
    // A session without an external key would match `undefined`.
    _check_arg(_is_string())(externalKey, 'externalKey');
    let count = 0;
    for (const [key, session] of [...this.Sessions.entries()]) {
      if (session.ExternalKey === externalKey) {
        this.Sessions.delete(key);
        if (!this.isExpired(session)) {
          count++;
        }
      }
    }
    return count;
  }

  public override async deleteByTenant(tenant: string): Promise<number> {
    _check_arg(_is_string())(tenant, 'tenant');
    let count = 0;
    for (const [key, session] of [...this.Sessions.entries()]) {
      if (session.Tenant === tenant) {
        this.Sessions.delete(key);
        if (!this.isExpired(session)) {
          count++;
        }
      }
    }
    return count;
  }

  public async truncate(): Promise<void> {
    this.Sessions = new Map<string, ISession>();
  }

  public async checkConfiguration(booting: { get<T>(path: string | string[]): T }): Promise<void> {
    if (booting.get<boolean | undefined>('authn.session.allowMemoryStore') === true) return;
    const env = authnAppEnv(booting);
    if (!isDevOrTestEnv(env)) {
      throw new InvalidOption(`MemorySessionStore keeps sessions in process memory, so they vanish on restart and are not shared between instances; outside development and test (env ${JSON.stringify(env ?? 'unset')}) use a shared store such as @spinajs/session-provider-db, or set authn.session.allowMemoryStore to true`);
    }
  }
}
