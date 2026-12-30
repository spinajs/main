import { SessionProvider, StoredSessionReader, belongsTo, encodeSessionData } from '@spinajs/authn-session';
import type { ISession } from '@spinajs/authn-session';
import { principalKey } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { Autoinject, Injectable } from '@spinajs/di';
import { Logger, Log } from '@spinajs/log';
import { DbSession } from './models/DbSession.js';
import type { DbSessionScopes } from './models/DbSession.js';
import { IdentifierQuoter, InsertBehaviour, Orm, RawQuery, SqlExpressions, modelDriver, rowsAffected, sql, toRawQuery } from '@spinajs/orm';
import { _check_arg, _is_string } from '@spinajs/util';
import type { DeleteQueryBuilder, IWhereBuilder, Scoped } from '@spinajs/orm';
import { Config } from '@spinajs/configuration';
import '@spinajs/authn-session/register-schema';
import { DateTime } from 'luxon';

export * from './models/DbSession.js';
export * from './schemas/session-db.configuration.js';
export * from './migrations/index.js';

type SessionCondition = <B extends IWhereBuilder<DbSession> & DbSessionScopes>(query: B, now: DateTime) => B;

/** A row read through `rows()`: whether its Expiration column holds a value; for touch also Data as the server's text. */
type SessionRow = DbSession & { ExpirationSet?: boolean; DataText?: string };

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

  @Autoinject()
  protected Reader: StoredSessionReader;

  @Config('authn.session.db.cleanupInterval')
  protected CleanupInterval: number;

  @Config('authn.session.db.cleanupBatch')
  protected CleanupBatch: number;

  protected CleanupTimer: ReturnType<typeof setInterval> | undefined;

  public async resolve() {
    await super.resolve();
    if (this.CleanupInterval === 0) {
      return;
    }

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
    const passed = await this.sweep(batch, (query, now) => query.passed(now));
    return passed + (await this.sweep(batch, (query) => query.pendingForever()));
  }

  private async sweep(batch: number, expired: SessionCondition): Promise<number> {
    let removed = 0;

    // spinajs-orm-ignore ORM102: deliberate batching, each pass deletes one cleanupBatch page until none is left
    for (;;) {
      const now = DateTime.now();
      // Ordered by the indexed column; MSSQL pages with OFFSET ... FETCH, which needs an ORDER BY.
      const ids = (await expired(DbSession.query().onPrimary().columns(['SessionId']), now).orderBy('Expiration').take(batch)).map((r) => r.SessionId);
      if (ids.length === 0) {
        break;
      }

      const deleted = rowsAffected(await expired(DbSession.destroy().whereIn('SessionId', ids), now));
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
   * Renews the stored row; the view supplies only Data, and with `only` that one entry of it. Update-only: a row deleted
   * since the read stays deleted, and a row stored in another State is left alone (SR-07).
   */
  public async touch(session: ISession, only?: string): Promise<boolean> {
    const { Container } = modelDriver(DbSession);
    const quoter = Container.resolve(IdentifierQuoter);
    const expressions = Container.resolve(SqlExpressions);
    const text = expressions.castText(quoter.quote('Data'));
    // Read and UPDATE share it: a row only the UPDATE refuses would be read again until renewStored gives up.
    const renewable = { SessionId: session.SessionId, State: session.State, ImpersonatorId: session.Impersonator ? principalKey(session.Impersonator) : null };

    return this.renewStored(
      session,
      only,
      async () => {
        const row: SessionRow | undefined = await this.rows()
          .select(RawQuery.create(`${text} AS ${quoter.quote('DataText')}`))
          .where(renewable)
          .live(DateTime.now())
          .first();
        const stored = row ? this.toSession(row) : null;
        return stored && { session: stored, text: row.DataText };
      },
      async (stored, next) => {
        const values: Partial<DbSession> = { Data: encodeSessionData(next.Data) };
        // A pending row keeps the expiration it was issued with (SR-07).
        if (next.State !== 'pending') {
          values.Expiration = this.persistable(next.Expiration);
        }
        // The read is not locked: this WHERE makes a delete, a State change or an expiry since the read write nothing.
        const update = DbSession.update(values).where(renewable).live(DateTime.now());
        if (only !== undefined) {
          update.where(toRawQuery(expressions.equalsExactly(text, sql`${stored.text}`)));
        }
        return rowsAffected(await update) > 0;
      },
    );
  }

  public async delete(sessionId: string): Promise<boolean> {
    return rowsAffected(await DbSession.destroy(sessionId)) === 1;
  }

  public async deleteBySubject(subject: IdentityRef, opts?: { includeImpersonations?: boolean; except?: string }): Promise<number> {
    const key = principalKey(subject);
    // SQL takes a damaged row for live by its Expiration, so the count comes from the sessions as they are read.
    const live = (await this.listBySubject(subject, opts)).filter((s) => s.SessionId !== opts?.except);
    await this.revoke(() => {
      const query = DbSession.destroy().ofSubject(key, opts?.includeImpersonations);
      return opts?.except === undefined ? query : query.where('SessionId', '!=', opts.except);
    });
    return live.length;
  }

  public async listBySubject(subject: IdentityRef, opts?: { includeImpersonations?: boolean }): Promise<ISession[]> {
    return (await this.matching(subject, opts?.includeImpersonations)).filter((s) => !this.isExpired(s));
  }

  public async deleteByExternalKey(externalKey: string): Promise<number> {
    // where('ExternalKey', null) would select every row without an external key.
    _check_arg(_is_string())(externalKey, 'externalKey');
    return this.revoke(() => DbSession.destroy().where('ExternalKey', externalKey));
  }

  public override async deleteByTenant(tenant: string): Promise<number> {
    // where('Tenant', null) would select every row bound to no tenant.
    _check_arg(_is_string())(tenant, 'tenant');
    return this.revoke(() => DbSession.destroy().where('Tenant', tenant));
  }

  /** Counts the live rows while it deletes them; the second DELETE ends the expired ones and any row saved since the first. */
  private async revoke(selected: () => DeleteQueryBuilder<DbSession> & Scoped<DbSessionScopes>): Promise<number> {
    const count = rowsAffected(await selected().live(DateTime.now()));
    await selected();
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
    const rows = await this.rows().ofSubject(key, includeImpersonations);

    return rows.map((r) => this.toSession(r)).filter((s): s is ISession => !!s && belongsTo(s, subject, includeImpersonations));
  }

  /** The session of a row, null without a readable Subject. A column that cannot be read makes it an expired one, so its owner can still end it. */
  protected toSession(row: SessionRow): ISession | null {
    return this.Reader.read({
      SessionId: row.SessionId,
      Subject: row.Subject,
      Impersonator: row.ImpersonatorId,
      State: row.State,
      Creation: row.CreatedAt,
      // The converter reads a value it cannot use as null, too.
      Expiration: row.Expiration ?? (row.ExpirationSet ? null : undefined),
      Data: row.Data,
      ExternalKey: row.ExternalKey,
      Tenant: row.Tenant,
    });
  }

  /** NULL is "never expires" in this table: only an absent Expiration may become NULL, any other value that is not a valid DateTime ends the session. */
  protected persistable(expiration: unknown): DateTime | null {
    if (expiration === undefined) {
      return null;
    }
    return DateTime.isDateTime(expiration) && expiration.isValid ? expiration : DateTime.fromMillis(0, { zone: 'utc' });
  }
}
