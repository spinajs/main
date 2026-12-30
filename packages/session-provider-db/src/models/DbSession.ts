import { ModelBase, Primary, Column, Connection, Model, DateTime as DT, IWhereBuilder, QueryScope } from '@spinajs/orm';
import { DateTime } from 'luxon';

/** Conditions on sessions, on every query of `DbSession`: `DbSession.query().ofSubject(key).live(DateTime.now())`. */
export class DbSessionScopes implements QueryScope {
  /** Sessions the principal key owns, and with `impersonations` those it opened as somebody else. */
  public ofSubject<B extends IWhereBuilder<DbSession> & DbSessionScopes>(this: B, key: string, impersonations = false): B {
    return this.where(function () {
      this.where('Subject', key);
      if (impersonations) {
        this.orWhere('ImpersonatorId', key);
      }
    });
  }

  /** The opposite of `passed()` and `pendingForever()`, as `SessionProvider.isExpired()` decides. */
  public live<B extends IWhereBuilder<DbSession> & DbSessionScopes>(this: B, now: DateTime): B {
    return this.where(function () {
      this.where('Expiration', '>', now).orWhere(function () {
        this.whereNull('Expiration').where('State', 'active');
      });
    });
  }

  /** Sessions whose expiration has passed. */
  public passed<B extends IWhereBuilder<DbSession> & DbSessionScopes>(this: B, now: DateTime): B {
    return this.where('Expiration', '<=', now);
  }

  /** Pending sessions without an expiration, which count as expired. The store reads a NULL or unknown State as pending. */
  public pendingForever<B extends IWhereBuilder<DbSession> & DbSessionScopes>(this: B): B {
    return this.whereNull('Expiration').where(function () {
      this.whereNull('State').orWhere('State', '!=', 'active');
    });
  }
}

@Connection('session-provider-connection')
@Model('user_sessions')
export class DbSession extends ModelBase {
  public static readonly _queryScopes: DbSessionScopes = new DbSessionScopes();

  @Primary()
  public SessionId: string;

  /** ISession.Creation: `@CreatedAt()` would keep the stored value when a session is saved again. */
  @DT()
  public CreatedAt: DateTime;

  /** `null`: the session never expires. */
  @DT({ nullable: true })
  public Expiration: DateTime | null;

  /**
   * Serialized session payload - see `encodeSessionData` / `decodeSessionData`.
   *
   * Declared as a string because that is what the WRITE path assigns:
   * `encodeSessionData` produces JSON text and a MySQL `json` column stores it
   * verbatim. What comes BACK depends on the driver - mysql2 parses a json
   * column into an object, sqlite returns the text - so the read path accepts
   * both. The declared type is deliberately not widened to `string | object`:
   * this model is exported, the object shape never escapes the provider, and
   * widening would force every consumer to narrow for a case it cannot observe.
   *
   * No `@Json()` decorator on purpose: the ORM's JsonValueConverter would
   * `JSON.stringify` the already-encoded string on write and double-encode
   * every session.
   */
  @Column({ family: 'json' })
  public Data: string;

  /** principalKey of the owner. */
  public Subject: string | null;

  /** principalKey of the impersonator. */
  public ImpersonatorId: string | null;

  /** 'active' | 'pending'. */
  public State: string | null;

  /** ISession.ExternalKey. */
  public ExternalKey: string | null;

  /** ISession.Tenant. */
  public Tenant: string | null;
}
