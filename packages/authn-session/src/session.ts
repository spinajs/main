import { DateTime } from 'luxon';
import { Autoinject, Injectable } from '@spinajs/di';
import { Config, Configuration } from '@spinajs/configuration';
import type { IdentityRef, SessionHandle } from '@spinajs/authn/contracts';
import { explicitAppEnv, isDevOrTestEnv } from '@spinajs/configuration-common';
import { InvalidOption } from '@spinajs/exceptions';
import { SessionProvider } from './contracts.js';
import type { ISession } from './contracts.js';
import { belongsTo } from './match.js';

/**
 * A stored session row. `SessionId` is the storage key the issuer gives it
 * (sha256 of the raw id); it has no default, so a raw-looking id can never
 * reach a store by accident.
 */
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

  @Config('authn.session.allowMemoryStore')
  protected AllowMemoryStore: boolean;

  // Only the Configuration says whether a source named the env, or it fell back to development.
  @Autoinject(Configuration)
  protected Configuration: Configuration;

  private saves = 0;

  /** Refuses a deployment that is neither development nor test, a deployment that names no env included, unless the flag allows it. */
  public async resolve(): Promise<void> {
    const env = explicitAppEnv(this.Configuration);
    if (this.AllowMemoryStore !== true && !isDevOrTestEnv(env)) {
      throw new InvalidOption(`MemorySessionStore keeps sessions in process memory, so they vanish on restart and are not shared between instances; outside development and test (env ${JSON.stringify(env ?? 'unset')}) use a shared store such as @spinajs/session-provider-db, or set authn.session.allowMemoryStore to true`);
    }
    await super.resolve();
  }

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
    this.applyInitialExpiration(session);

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
  public touch(session: ISession, only?: string): Promise<boolean> {
    const key = session.SessionId;
    return this.renewStored(
      session,
      only,
      () => {
        const row = this.Sessions.get(key);
        return Promise.resolve(row ? { session: row } : null);
      },
      (stored, next) => {
        const unchanged = this.Sessions.get(key) === stored.session;
        if (unchanged) {
          this.Sessions.set(key, Object.assign(copyOf(stored.session), next));
        }
        return Promise.resolve(unchanged);
      },
    );
  }

  public async delete(sessionId: string): Promise<boolean> {
    return this.Sessions.delete(sessionId);
  }

  public async deleteBySubject(subject: IdentityRef, opts?: { includeImpersonations?: boolean; except?: string }): Promise<number> {
    return this.end((s) => s.SessionId !== opts?.except && belongsTo(s, subject, opts?.includeImpersonations));
  }

  public async listBySubject(subject: IdentityRef, opts?: { includeImpersonations?: boolean }): Promise<ISession[]> {
    return [...this.Sessions.values()].filter((s) => !this.isExpired(s) && belongsTo(s, subject, opts?.includeImpersonations)).map(copyOf);
  }

  public async deleteByExternalKey(externalKey: string): Promise<number> {
    return this.end((s) => s.ExternalKey === externalKey);
  }

  public async deleteByTenant(tenant: string): Promise<number> {
    return this.end((s) => s.Tenant === tenant);
  }

  /** Deletes the rows that `selected` takes, expired ones included, and counts the live ones. */
  private end(selected: (session: ISession) => boolean): number {
    const ended = [...this.Sessions.values()].filter(selected);
    ended.forEach((s) => this.Sessions.delete(s.SessionId));
    return ended.filter((s) => !this.isExpired(s)).length;
  }

  public async truncate(): Promise<void> {
    this.Sessions = new Map<string, ISession>();
  }
}
