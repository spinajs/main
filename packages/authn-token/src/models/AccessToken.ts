import { Connection, CreatedAt, DateTime as DT, Hidden, Json, Model, ModelBase, Primary, Set } from '@spinajs/orm';
import type { TokenKind, TokenScope } from '@spinajs/authn/contracts';
import { DateTime } from 'luxon';
import { v4 as uuidv4 } from 'uuid';
import { _check_arg, _default } from '@spinajs/util';

export const TOKEN_KINDS: readonly string[] = ['pat', 'service', 'agent'] satisfies readonly TokenKind[];

/**
 * Personal access token. Only the SHA-256 hash of the token is stored;
 * the plaintext is returned once at creation and cannot be recovered.
 */
@Connection('default')
@Model('rbac_access_tokens')
export class AccessToken extends ModelBase<AccessToken> {
  public constructor(data?: Partial<AccessToken>) {
    super(data);
    this.Uuid = _check_arg(_default(uuidv4()))(this.Uuid, 'uuid');

    // setDefaults() copies the raw column default from tableInfo, i.e. the SQL text "'pat'" with its quotes.
    // Rows read from the db are built empty and hydrated afterwards, so this never rewrites a stored kind.
    if (!TOKEN_KINDS.includes(this.Kind)) {
      this.Kind = 'pat';
    }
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
  public PreviousToken?: string;

  /** The instant the previous secret stops working; see `PreviousToken`. */
  @DT()
  public PreviousValidUntil?: DateTime<true>;

  /**
   * Roles allowed on this token. Effective roles at request time are the
   * intersection of this list with the owner's current roles.
   */
  @Set()
  public Roles!: string[];

  /**
   * The profile (a role name) this token is pinned to; absent for a token
   * scoped by its roles alone. Validated against
   * `TokenProfilePolicy.allowedProfiles` at creation and on every request.
   */
  public Profile?: string;

  /**
   * Absolute expiration. A row without one never validates (SR-08).
   *
   * Optional, not `DateTime | null`: `@DateTime()` reads `design:type`, which a union emits as `Object`.
   */
  @DT()
  public ExpiresAt?: DateTime<true>;

  @CreatedAt()
  public CreatedAt!: DateTime<true>;

  /**
   * Last successful authentication with this token. Updated throttled.
   * Null/absent until the token is used for the first time - see the note on
   * `ExpiresAt` for why this is optional rather than a nullable union.
   */
  @DT()
  public LastUsedAt?: DateTime<true>;

  @Hidden()
  public user_id!: number;

  public Kind!: TokenKind;

  /**
   * JSON `TokenScope`; null for a token without scope limits.
   */
  @Json()
  public Scope?: TokenScope;

  /**
   * Set once the token is revoked. Optional for the reason given on `ExpiresAt`.
   */
  @DT()
  public RevokedAt?: DateTime<true>;

  public LastUsedIp?: string;

  /**
   * The tenant scope the token was created in: a tenant id, '*' across all tenants; absent for one created outside any.
   * A tenant-aware entry point refuses the token inside another tenant.
   */
  public Tenant?: string;
}
