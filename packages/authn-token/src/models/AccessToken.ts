import { randomUUID } from 'node:crypto';
import { Connection, CreatedAt, DateTime as DT, Hidden, Json, Model, ModelBase, Primary, Set } from '@spinajs/orm';
import type { TokenKind, TokenScope } from '@spinajs/authn/contracts';
import { DateTime } from 'luxon';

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
}
