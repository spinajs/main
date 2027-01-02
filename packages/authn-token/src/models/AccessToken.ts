import { randomUUID } from 'node:crypto';
import { Connection, CreatedAt, DateTime as DT, Hidden, Json, Model, ModelBase, Primary, Set } from '@spinajs/orm';
import type { IWhereBuilder, QueryScope } from '@spinajs/orm';
import type { IdentityRef, TokenKind, TokenRecord, TokenScope } from '@spinajs/authn/contracts';
import { UnexpectedServerError } from '@spinajs/exceptions';
import { isNonEmptyString } from '@spinajs/util';
import { DateTime } from 'luxon';

import { storedScope } from '../scope.js';
import { isTokenTenant } from '../service/tenant.js';

export const TOKEN_KINDS: readonly string[] = ['pat', 'service', 'agent'] satisfies readonly TokenKind[];

function toDate(v: unknown): Date | null {
  const d = DateTime.isDateTime(v) ? v.toJSDate() : v instanceof Date ? v : null;
  return d !== null && !Number.isNaN(d.getTime()) ? d : null;
}

/** The conditions of the queries on `rbac_access_tokens`. */
export class AccessTokenScopes implements QueryScope {
  /** Not revoked; an expired token is included. */
  public live<B extends IWhereBuilder<AccessToken> & AccessTokenScopes>(this: B): B {
    return this.whereNull('RevokedAt');
  }

  public ofOwner<B extends IWhereBuilder<AccessToken> & AccessTokenScopes>(this: B, rowId: number): B {
    return this.where('user_id', rowId);
  }

  /** Created in this tenant scope; without one, a token of any. */
  public inTenant<B extends IWhereBuilder<AccessToken> & AccessTokenScopes>(this: B, tenant: string | undefined): B {
    return tenant === undefined ? this : this.where('Tenant', tenant);
  }

  /** The current or the previous secret has this hash; each side has an index, so the database can use both. */
  public byHash<B extends IWhereBuilder<AccessToken> & AccessTokenScopes>(this: B, hash: string): B {
    return this.where(function () {
      this.where('Token', hash).orWhere('PreviousToken', hash);
    });
  }

  /** Can never validate again at `now`: expired, without an expiry, or revoked. */
  public dueForDeletion<B extends IWhereBuilder<AccessToken> & AccessTokenScopes>(this: B, now: Date): B {
    return this.where(function () {
      this.where('ExpiresAt', '<=', now)
        .orWhere(function () {
          this.whereNull('ExpiresAt');
        })
        .orWhere(function () {
          this.whereNotNull('RevokedAt');
        });
    });
  }
}

/**
 * Personal access token. Only the SHA-256 hash of the token is stored;
 * the plaintext is returned once at creation and cannot be recovered.
 */
@Connection('default')
@Model('rbac_access_tokens')
export class AccessToken extends ModelBase<AccessToken> {
  public static readonly _queryScopes: AccessTokenScopes = new AccessTokenScopes();

  public constructor(data?: Partial<AccessToken>) {
    super(data);
    this.Uuid ??= randomUUID();
  }

  /**
   * Internal row id, never leaves the process. Tokens are addressed by Uuid.
   */
  @Primary()
  @Hidden()
  public Id!: number;

  /**
   * Public identifier used by the API and CLI.
   */
  public Uuid!: string;

  /**
   * Human readable label ("ci deploy key").
   */
  public Name!: string;

  /**
   * SHA-256 hex digest of the plaintext token. Hidden: even the hash is
   * internal - leaking it invites offline correlation.
   */
  @Hidden()
  public Token!: string;

  /**
   * SHA-256 hex digest of the secret a rotation replaced, kept until `PreviousValidUntil` so a deployment can swap it
   * without downtime. Hidden for the reason given on `Token`.
   */
  @Hidden()
  public PreviousToken!: string | null;

  /** The instant the previous secret stops working; see `PreviousToken`. */
  @DT({ nullable: true })
  public PreviousValidUntil!: DateTime | null;

  /**
   * Roles allowed on this token. Effective roles at request time are the
   * intersection of this list with the owner's current roles.
   */
  @Set()
  public Roles!: string[];

  /**
   * The profile (a role name) this token is pinned to; null for a token
   * scoped by its roles alone. Validated against
   * `TokenProfilePolicy.allowedProfiles` at creation and on every request.
   */
  public Profile!: string | null;

  /** Absolute expiration. A row without one never validates. */
  @DT({ nullable: true })
  public ExpiresAt!: DateTime | null;

  @CreatedAt()
  public CreatedAt!: DateTime;

  /** Last successful authentication with this token, updated throttled; null until the first one. */
  @DT({ nullable: true })
  public LastUsedAt!: DateTime | null;

  @Hidden()
  public user_id!: number;

  public Kind!: TokenKind;

  /**
   * JSON `TokenScope`; null for a token without scope limits.
   */
  @Json()
  public Scope!: TokenScope | null;

  /** Set once the token is revoked. */
  @DT({ nullable: true })
  public RevokedAt!: DateTime | null;

  public LastUsedIp!: string | null;

  /**
   * The tenant scope the token was created in: a tenant id, '*' across all tenants; null for one created outside any.
   * A tenant-aware entry point refuses the token inside another tenant.
   */
  public Tenant!: string | null;

  /** The instant the token expires; a row without one is expired, never eternal. */
  public expiry(): number {
    return toDate(this.ExpiresAt)?.getTime() ?? Number.NEGATIVE_INFINITY;
  }

  /**
   * When the secret with this hash stops counting as one of this token: never for the current one, at PreviousValidUntil
   * for the previous one. Null when it does not count, also for a stored hash that differs in case or padding (a collation
   * quirk).
   */
  public secretEndsAt(hash: string, now: number): number | null {
    if (this.Token === hash) {
      return Number.POSITIVE_INFINITY;
    }
    const until = this.PreviousToken === hash ? toDate(this.PreviousValidUntil) : null;
    return until !== null && until.getTime() > now ? until.getTime() : null;
  }

  /** What callers see of this row, which belongs to `owner`: no hash, no row id. */
  public toRecord(owner: IdentityRef): TokenRecord {
    const roles = (this.Roles ?? []).filter(isNonEmptyString);
    const createdAt = toDate(this.CreatedAt);
    if (createdAt === null) {
      throw new UnexpectedServerError(`Access token ${this.Uuid} has an unreadable CreatedAt`);
    }
    const lastUsedAt = toDate(this.LastUsedAt);
    const scope = storedScope(this.Scope, this.Kind === 'agent');

    return {
      id: this.Uuid,
      owner: { type: owner.type, id: owner.id },
      name: this.Name,
      kind: this.Kind,
      ...(roles.length > 0 ? { roles } : {}),
      ...(this.Profile ? { profile: this.Profile } : {}),
      ...(scope ? { scope } : {}),
      createdAt,
      // A row without expiry reads as expired at its creation.
      expiresAt: toDate(this.ExpiresAt) ?? createdAt,
      ...(lastUsedAt !== null ? { lastUsedAt } : {}),
      ...(this.LastUsedIp ? { lastUsedIp: this.LastUsedIp } : {}),
      ...(isTokenTenant(this.Tenant) ? { tenant: this.Tenant } : {}),
    };
  }
}
