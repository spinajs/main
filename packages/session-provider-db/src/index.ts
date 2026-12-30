import { SessionProvider, UserSession, belongsTo, encodeSessionData, decodeSessionData, refFromKey } from '@spinajs/authn-session';
import type { ISession } from '@spinajs/authn-session';
import { principalKey } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { Autoinject, Injectable } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { Logger, Log } from '@spinajs/log';
import { DbSession } from './models/DbSession.js';
import { InsertBehaviour, Orm, rowsAffected } from '@spinajs/orm';
import { sameInstant } from '@spinajs/util';
import type { WhereFunction } from '@spinajs/orm';
import { Config } from '@spinajs/configuration';
import '@spinajs/authn-session/register-schema';
import { DateTime } from 'luxon';
import { sessionDataFromColumn } from './session-row.js';

export * from './models/DbSession.js';
export * from './schemas/session-db.configuration.js';
export * from './migrations/index.js';

/** A row read through `rows()`: whether its Expiration column holds a value. */
type SessionRow = DbSession & { ExpirationSet?: boolean };

/** JSON.parse's SyntaxError and the Map reader's TypeError quote the stored Data; decodeSessionData's InvalidArgument names only a type. */
function withoutStoredText(err: unknown, message: string): unknown {
  if (err instanceof SyntaxError) {
    return new SyntaxError(message);
  }
  return err instanceof TypeError ? new TypeError(message) : err;
}

/** Only NULL means none; SQLite also keeps a blob in these TEXT columns. */
function unreadableRevocationColumn(row: DbSession): 'Impersonator' | 'ExternalKey' | 'Tenant' | undefined {
  const external: unknown = row.ExternalKey;
  const tenant: unknown = row.Tenant;
  if (row.ImpersonatorId != null && !refFromKey(row.ImpersonatorId)?.id) {
    return 'Impersonator';
  }
  if (external != null && typeof external !== 'string') {
    return 'ExternalKey';
  }
  return tenant != null && typeof tenant !== 'string' ? 'Tenant' : undefined;
}

const passedAt = (now: DateTime): WhereFunction<DbSession> =>
  function () {
    this.where('Expiration', '<=', now);
  };

/** isExpired counts a pending row without an Expiration as expired; toSession reads a NULL or unknown State as pending. */
const pendingWithoutExpiration: WhereFunction<DbSession> = function () {
  this.whereNull('Expiration').where(function () {
    this.whereNull('State').orWhere('State', '!=', 'active');
  });
};

/**
 * Relational-db backed session store. Subject, Impersonator and State live in
 * their own indexed columns (principal keys).
 */
@Injectable(SessionProvider)
export class DbSessionStore extends SessionProvider {
  @Logger('db-session-store')
  protected Log: Log;

  /** Never read: injecting it installs the model methods, and makes the container close this store before the connections. */
  @Autoinject(Orm)
  protected Orm: Orm;

  @Config('authn.session.db.cleanupInterval')
  protected CleanupInterval: number;

  @Config('authn.session.db.cleanupBatch')
  protected CleanupBatch: number;

  protected CleanupTimer: ReturnType<typeof setInterval> | undefined;

  public async resolve() {
    await super.resolve();

    this.CleanupTimer = setInterval(async () => {
      // An unhandled rejection here would end the process; the next tick retries.
      try {
        const count = await this.cleanupExpired();
        if (count > 0) {
          this.Log.info({ count }, 'Cleaned up expired session, count: ${count}');
        }
      } catch (err) {
        this.Log.error(err as Error, 'Expired session cleanup failed');
      }
    }, this.CleanupInterval);

    // do not keep the process alive solely for the cleanup timer
    this.CleanupTimer.unref?.();
  }

  public async dispose() {
    clearInterval(this.CleanupTimer);
    this.CleanupTimer = undefined;
  }

  /**
   * Removes every session whose expiration has passed, and every pending one without an expiration (isExpired
   * counts it as expired), `cleanupBatch` rows per DELETE.
   *
   * @returns how many sessions were removed
   */
  public async cleanupExpired(): Promise<number> {
    const batch = this.CleanupBatch;
    // Two passes, so each reads its rows through the Expiration index: one OR of both conditions scans the whole index.
    const passed = await this.sweep(batch, passedAt);
    return passed + (await this.sweep(batch, () => pendingWithoutExpiration));
  }

  private async sweep(batch: number, expired: (now: DateTime) => WhereFunction<DbSession>): Promise<number> {
    let removed = 0;

    // spinajs-orm-ignore ORM102: deliberate batching, each pass deletes one cleanupBatch page until none is left
    for (;;) {
      const now = DateTime.now();
      // Ordered by the indexed column; MSSQL pages with OFFSET ... FETCH, which needs an ORDER BY.
      const ids = (await DbSession.query().onPrimary().columns(['SessionId']).where(expired(now)).orderBy('Expiration').take(batch)).map((r) => r.SessionId);
      if (ids.length === 0) {
        break;
      }

      const deleted = rowsAffected(await DbSession.destroy().whereIn('SessionId', ids).where(expired(now)));
      removed += deleted;
      if (ids.length < batch || deleted === 0) {
        break;
      }
    }

    return removed;
  }

  public async restore(sessionId: string): Promise<ISession | null> {
    const row = await this.rows().where({ SessionId: sessionId }).first();

    if (!row) {
      return null;
    }

    const session = this.toSession(row);

    if (!session || this.isExpired(session)) {
      return null;
    }

    return session;
  }

  public async save(session: ISession): Promise<void> {
    if (session.Expiration === undefined) {
      this.applyInitialExpiration(session);
    }

    // Values go through the constructor: the upsert skips a null assigned later, as a default nobody set, and an old value would stay.
    const row = new DbSession({
      SessionId: session.SessionId,
      CreatedAt: session.Creation,
      Expiration: this.persistable(session.Expiration),
      Subject: principalKey(session.Subject),
      ImpersonatorId: session.Impersonator ? principalKey(session.Impersonator) : null,
      State: session.State,
      Data: encodeSessionData(session.Data),
      ExternalKey: session.ExternalKey ?? null,
      Tenant: session.Tenant ?? null,
    } satisfies Partial<DbSession>);

    await row.insert(InsertBehaviour.InsertOrUpdate);
  }

  /**
   * Renews the stored row; the view supplies only Data. Update-only: a row deleted since the read stays deleted, and a
   * row stored in another State is left alone (SR-07).
   */
  public async touch(session: ISession): Promise<boolean> {
    const row = await this.rows().where({ SessionId: session.SessionId }).first();
    const stored = row ? this.toSession(row) : null;
    if (!stored || stored.State !== session.State || this.isExpired(stored)) {
      return false;
    }

    const renewed = new UserSession({ ...stored, Data: session.Data });
    this.applyRenewedExpiration(renewed);
    const written = this.persistable(renewed.Expiration);
    const values: Partial<DbSession> = { Data: encodeSessionData(session.Data) };
    // A pending row keeps the expiration it was issued with (SR-07); writing a view's absent one would store NULL, "never".
    if (renewed.State !== 'pending') {
      values.Expiration = written;
    }
    const now = DateTime.now();
    // The read is not locked: this WHERE makes a delete, a State change or an expiry since the read write nothing.
    const result = await DbSession.update(values)
      .where('SessionId', session.SessionId)
      .where('State', session.State)
      .where(function () {
        this.whereNull('Expiration').orWhere('Expiration', '>', now);
      })
      .where(function () {
        if (session.Impersonator) {
          this.where('ImpersonatorId', principalKey(session.Impersonator));
        } else {
          this.whereNull('ImpersonatorId');
        }
      });

    if (rowsAffected(result) === 0 || renewed.State === 'pending') {
      return false;
    }

    session.Expiration = renewed.Expiration;
    return !sameInstant(this.persistable(stored.Expiration) ?? undefined, written ?? undefined);
  }

  public async delete(sessionId: string): Promise<boolean> {
    return rowsAffected(await DbSession.destroy(sessionId)) === 1;
  }

  /**
   * Live rows are deleted by key so the count is exact; a second DELETE by
   * Subject / ImpersonatorId then also ends 3.0 rows saved since the read
   * (a rotation racing a ban).
   */
  public async deleteBySubject(subject: IdentityRef, opts?: { includeImpersonations?: boolean; except?: string }): Promise<number> {
    const targets = (await this.matching(subject, opts?.includeImpersonations)).filter((s) => s.SessionId !== opts?.except);
    const live = targets.filter((s) => !this.isExpired(s)).map((s) => s.SessionId);
    const dead = targets.filter((s) => this.isExpired(s)).map((s) => s.SessionId);

    const count = live.length > 0 ? rowsAffected(await DbSession.destroy(live)) : 0;
    if (dead.length > 0) {
      await DbSession.destroy(dead);
    }

    const key = principalKey(subject);
    const query = DbSession.destroy().where(function () {
      this.where('Subject', key);
      if (opts?.includeImpersonations === true) {
        this.orWhere('ImpersonatorId', key);
      }
    });
    if (opts?.except !== undefined) {
      query.where('SessionId', '!=', opts.except);
    }
    await query;

    return count;
  }

  public async listBySubject(subject: IdentityRef, opts?: { includeImpersonations?: boolean }): Promise<ISession[]> {
    return (await this.matching(subject, opts?.includeImpersonations)).filter((s) => !this.isExpired(s));
  }

  /** As deleteBySubject: live rows by key for an exact count, then a DELETE by ExternalKey for rows saved since the read. */
  public async deleteByExternalKey(externalKey: string): Promise<number> {
    const rows = (await this.rows().where('ExternalKey', externalKey)).map((r) => this.toSession(r, true)).filter((s): s is ISession => !!s);
    const live = rows.filter((s) => !this.isExpired(s)).map((s) => s.SessionId);
    const count = live.length > 0 ? rowsAffected(await DbSession.destroy(live)) : 0;
    await DbSession.destroy().where('ExternalKey', externalKey);
    return count;
  }

  /** As deleteByExternalKey, by the Tenant column. */
  public override async deleteByTenant(tenant: string): Promise<number> {
    // where('Tenant', null) would select every row bound to no tenant.
    if (typeof tenant !== 'string') {
      throw new InvalidArgument(`DbSessionStore: the tenant of deleteByTenant must be text, got ${String(tenant)}`);
    }
    const rows = (await this.rows().where('Tenant', tenant)).map((r) => this.toSession(r, true)).filter((s): s is ISession => !!s);
    const live = rows.filter((s) => !this.isExpired(s)).map((s) => s.SessionId);
    const count = live.length > 0 ? rowsAffected(await DbSession.destroy(live)) : 0;
    await DbSession.destroy().where('Tenant', tenant);
    return count;
  }

  public async truncate(): Promise<void> {
    await DbSession.truncate();
  }

  /**
   * Every select whose rows go to toSession() starts here. A replica that is behind may still hold an ended session.
   * The converter reads an unreadable Expiration as null, as it reads NULL; the flag tells the two apart.
   */
  private rows() {
    return DbSession.query()
      .onPrimary()
      .select('*')
      .selectCondition('ExpirationSet', function () {
        this.whereNotNull('Expiration');
      });
  }

  /** Rows of the subject, expired ones included. */
  protected async matching(subject: IdentityRef, includeImpersonations?: boolean): Promise<ISession[]> {
    const key = principalKey(subject);
    const rows = await this.rows().where(function () {
      this.where('Subject', key);
      if (includeImpersonations === true) {
        this.orWhere('ImpersonatorId', key);
      }
    });

    return rows.map((r) => this.toSession(r, true)).filter((s): s is ISession => !!s && belongsTo(s, subject, includeImpersonations));
  }

  /**
   * The session of a row; null for a row without a readable Subject. `lenient`
   * (revocation and listing): a row whose Data does not decode keeps the owner
   * its columns give and an empty Data, so one bad row cannot make a
   * revokeAll throw.
   */
  protected toSession(row: SessionRow, lenient = false): ISession | null {
    const subject = refFromKey(row.Subject);
    if (!subject?.id) {
      return null;
    }

    let data: Map<string, unknown>;
    try {
      data = decodeSessionData(sessionDataFromColumn(row.Data));
    } catch (err) {
      if (!lenient) {
        throw withoutStoredText(err, `A session of ${row.Subject} has Data that does not decode`);
      }
      this.Log.warn(`Session row with undecodable Data skipped in a subject lookup`);
      data = new Map();
    }

    return new UserSession({
      SessionId: row.SessionId,
      Subject: subject,
      Impersonator: refFromKey(row.ImpersonatorId),
      State: row.State === 'active' ? 'active' : 'pending',
      Creation: row.CreatedAt,
      Expiration: this.expirationOf(row),
      Data: data,
      ExternalKey: row.ExternalKey ?? undefined,
      Tenant: row.Tenant ?? undefined,
    });
  }

  /**
   * Only NULL means "never": an Expiration no converter reads counts as passed. So does a
   * present but unreadable column a revocation selects by, which that revocation's equality
   * cannot match: the session must not outlive it.
   */
  private expirationOf(row: SessionRow): DateTime | undefined {
    const column = unreadableRevocationColumn(row);
    if (column === undefined && (row.ExpirationSet !== true || row.Expiration != null)) {
      return row.Expiration ?? undefined;
    }
    // The session id is the storage key of a bearer credential: the warning names the subject only.
    const what = column === undefined ? 'an Expiration that is not a datetime the store can read' : `an ${column} the store cannot read`;
    this.Log.warn(`A session of ${row.Subject} has ${what}; it is treated as expired`);
    return DateTime.fromMillis(0, { zone: 'utc' });
  }

  /** NULL is "never expires" in this table: only an absent Expiration may become NULL, any other value that is not a valid DateTime ends the session. */
  protected persistable(expiration: unknown): DateTime | null {
    if (expiration === undefined) {
      return null;
    }
    return DateTime.isDateTime(expiration) && expiration.isValid ? expiration : DateTime.fromMillis(0, { zone: 'utc' });
  }
}
