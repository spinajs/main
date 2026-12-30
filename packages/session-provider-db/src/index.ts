import { SessionProvider, UserSession, encodeSessionData, decodeSessionData } from '@spinajs/authn-session';
import type { ISession } from '@spinajs/authn-session';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { Injectable } from '@spinajs/di';
import { Logger, Log } from '@spinajs/log';
import { DbSession } from './models/DbSession.js';
import { IdentifierQuoter, InsertBehaviour, RawQuery, SqlExpressions, sql, toRawQuery } from '@spinajs/orm';
import type { IUpdateResult } from '@spinajs/orm';
import { Config } from '@spinajs/configuration';
import '@spinajs/authn-session/register-schema';
import { DateTime } from 'luxon';
import { refKey, refOf, sessionDataFromColumn } from './session-row.js';

export * from './models/DbSession.js';
export * from './migrations/UserSessionDBSqlMigration_2022_06_28_01_20_00.js';
export * from './migrations/UserSessionExpirationIndex_2026_10_21_00_00_00.js';
export * from './migrations/UserSessionExternalKey_2026_10_21_00_01_00.js';

const sameRef = (a: IdentityRef | undefined, b: IdentityRef) => !!a && a.type === b.type && a.id === b.id;

const belongsTo = (s: ISession, subject: IdentityRef, includeImpersonations?: boolean) => sameRef(s.Subject, subject) || (includeImpersonations === true && sameRef(s.Impersonator, subject));

const rowsAffected = (result: unknown) => (result as IUpdateResult | undefined)?.RowsAffected ?? 0;

/**
 * Relational-db backed session store. Subject, Impersonator and State live in
 * their own indexed columns (principal keys).
 */
@Injectable(SessionProvider)
export class DbSessionStore extends SessionProvider {
  @Logger('db-session-store')
  protected Log: Log;

  @Config('authn.session.db.cleanupInterval', {
    defaultValue: 10 * 60 * 1000,
  })
  protected CleanupInterval: number;

  @Config('authn.session.db.cleanupBatch', {
    defaultValue: 500,
  })
  protected CleanupBatch: number;

  protected CleanupTimer: ReturnType<typeof setInterval> | undefined;

  public async resolve() {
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
   * Removes every session whose expiration has passed, `cleanupBatch` rows per DELETE.
   *
   * @returns how many sessions were removed
   */
  public async cleanupExpired(): Promise<number> {
    const batch = Math.max(1, Math.floor(this.CleanupBatch) || 500);
    let removed = 0;

    for (;;) {
      const now = DateTime.now();
      // Ordered by the indexed column; MSSQL pages with OFFSET ... FETCH, which needs an ORDER BY.
      const ids = (await DbSession.query().columns(['SessionId']).where('Expiration', '<=', now).orderBy('Expiration').take(batch)).map((r) => r.SessionId);
      if (ids.length === 0) {
        break;
      }

      const deleted = rowsAffected(await DbSession.destroy().whereIn('SessionId', ids).where('Expiration', '<=', now));
      removed += deleted;
      if (ids.length < batch || deleted === 0) {
        break;
      }
    }

    return removed;
  }

  public async restore(sessionId: string): Promise<ISession | null> {
    const row = await DbSession.where({
      SessionId: sessionId,
    }).first();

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

    const s = await DbSession.getOrNew({
      SessionId: session.SessionId,
    });

    s.SessionId = session.SessionId;
    s.CreatedAt = session.Creation;
    // column is nullable; a never-expiring session persists a NULL Expiration
    s.Expiration = (session.Expiration ?? null) as DateTime;
    s.Subject = refKey(session.Subject);
    s.ImpersonatorId = session.Impersonator ? refKey(session.Impersonator) : null;
    s.State = session.State;
    s.Data = encodeSessionData(session.Data);
    s.ExternalKey = session.ExternalKey ?? null;

    await s.insert(InsertBehaviour.InsertOrUpdate);
  }

  /**
   * Update-only: a row deleted since the read stays deleted, and a row stored in another State is left alone (SR-07).
   * With `only`, that one entry of Data.
   */
  public async touch(session: ISession, only?: string): Promise<boolean> {
    if (only !== undefined) {
      return this.renewStored(session, only, () => this.readForTouch(session), (stored, next) => this.writeRenewal(next, stored.sameData));
    }

    const current = session.Expiration;
    this.applyRenewedExpiration(session);
    if (!(await this.writeRenewal(session))) {
      session.Expiration = current;
      return false;
    }

    return !this.expirationEquals(current, session.Expiration);
  }

  /** The stored session, with the condition that its Data is still the text read here: a json column has no other exact compare. */
  private async readForTouch(view: ISession): Promise<{ session: ISession; sameData: RawQuery } | null> {
    const query = DbSession.query();
    const quoter = query.Container.resolve(IdentifierQuoter);
    const expressions = query.Container.resolve(SqlExpressions);
    const text = expressions.castText(quoter.quote('Data'));

    const row = (await query
      .select('*')
      .select(RawQuery.create(`${text} AS ${quoter.quote('DataText')}`))
      .where({ SessionId: view.SessionId })
      .first()) as (DbSession & { DataText: string }) | undefined;
    // toSession reads any other text than 'active' as pending, which the write would refuse in every round.
    const session = row && row.State === view.State ? this.toSession(row) : null;

    return row && session ? { session, sameData: toRawQuery(expressions.equalsExactly(text, sql`${row.DataText}`)) } : null;
  }

  private async writeRenewal(session: ISession, sameData?: RawQuery): Promise<boolean> {
    const now = DateTime.now();
    const query = DbSession.update({
      Expiration: (session.Expiration ?? null) as DateTime,
      Data: encodeSessionData(session.Data),
    })
      .where('SessionId', session.SessionId)
      .where('State', session.State)
      .where(function () {
        this.whereNull('Expiration').orWhere('Expiration', '>', now);
      });
    if (sameData) {
      query.where(sameData);
    }

    return rowsAffected(await query) > 0;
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

    const key = refKey(subject);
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
    const rows = (await DbSession.where('ExternalKey', externalKey)).map((r) => this.toSession(r, true)).filter((s): s is ISession => !!s);
    const live = rows.filter((s) => !this.isExpired(s)).map((s) => s.SessionId);
    const count = live.length > 0 ? rowsAffected(await DbSession.destroy(live)) : 0;
    await DbSession.destroy().where('ExternalKey', externalKey);
    return count;
  }

  public async truncate(): Promise<void> {
    await DbSession.truncate();
  }

  /** Rows of the subject, expired ones included. */
  protected async matching(subject: IdentityRef, includeImpersonations?: boolean): Promise<ISession[]> {
    const key = refKey(subject);
    const rows = await DbSession.where(function () {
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
  protected toSession(row: DbSession, lenient = false): ISession | null {
    const subject = refOf(row.Subject);
    if (!subject) {
      return null;
    }

    let data: Map<string, unknown>;
    try {
      data = decodeSessionData(sessionDataFromColumn(row.Data));
    } catch (err) {
      if (!lenient) {
        throw err;
      }
      this.Log.warn(`Session row with undecodable Data skipped in a subject lookup`);
      data = new Map();
    }

    return new UserSession({
      SessionId: row.SessionId,
      Subject: subject,
      Impersonator: refOf(row.ImpersonatorId),
      State: row.State === 'active' ? 'active' : 'pending',
      Creation: row.CreatedAt,
      Expiration: row.Expiration ?? undefined,
      Data: data,
      ExternalKey: row.ExternalKey ?? undefined,
    });
  }

  private expirationEquals(a: DateTime | undefined, b: DateTime | undefined): boolean {
    if (a === undefined || b === undefined) {
      return a === b;
    }
    return a.toMillis() === b.toMillis();
  }
}
