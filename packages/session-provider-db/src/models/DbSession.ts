import { ModelBase, Primary, Column, Connection, Model, DateTime as DT, IWhereBuilder, QueryScope } from '@spinajs/orm';
import { DateTime } from 'luxon';

/** Conditions on sessions, on every query of `DbSession`: `DbSession.query().ofSubject(key).live(DateTime.now())`. */
export class DbSessionScopes implements QueryScope {
  /** Sessions the principal key owns, and with `impersonations` those it opened as somebody else. */
  public ofSubject<B extends IWhereBuilder<DbSession> & DbSessionScopes>(this: B, key: string, impersonations = false): B {
    return this.where(function () {
      this.whereExactly('Subject', key);
      if (impersonations) {
        this.orWhere(function () {
          this.whereExactly('ImpersonatorId', key);
        });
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

  /** Sessions without an expiration whose State is not `active`: they count as expired. */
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
   * JSON text from `encodeSessionData`. A driver that parses json columns reads it back as an object.
   * No `@Json()`: it would encode the text a second time.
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
