import { AUTHZ_CONNECTION } from '@spinajs/authz';
import type { Policy } from '../../contracts.js';
import { Connection, DateTime as DateTimeColumn, Json, Model, ModelBase, Primary } from '@spinajs/orm';
// A value import: @DateTime() reads the property's design type.
import { DateTime } from 'luxon';

export const AUTHZ_POLICY_TABLE = 'authz_policy';

// Widths of the authz_policy columns a policy fills (design §9.1).
export const POLICY_ID_MAX_LENGTH = 64;
export const POLICY_TEXT_MAX_LENGTH = 64;
export const POLICY_ACTOR_MAX_LENGTH = 100;

/** An `authz_policy` row. */
export interface PolicyFields {
  readonly id: string;
  readonly effect: string;
  readonly permissions: readonly string[];
  readonly resource_types: readonly string[] | null;
  readonly principal_types: readonly string[] | null;
  readonly actor_types: readonly string[] | null;
  readonly scope_type: string;
  readonly scope_id: string;
  readonly condition: NonNullable<Policy['when']> | null;
  readonly fields: NonNullable<Policy['fields']> | null;
  readonly reason: string | null;
  readonly priority: number | null;
  readonly expires_at: DateTime | null;
  readonly created_by: string | null;
  readonly created_at: DateTime;
}

/** The columns a write passes. */
export type PolicyValues = { -readonly [K in keyof PolicyFields]?: PolicyFields[K] };

// expires_at is typed DateTime: @DateTime() reads the design type, which `DateTime | null` compiles to
// Object. PolicyFields carries the null.
@Connection(AUTHZ_CONNECTION)
@Model(AUTHZ_POLICY_TABLE)
export class PolicyRecord extends ModelBase<PolicyRecord> implements PolicyFields {
  @Primary({ generated: 'assigned' })
  public id!: string;

  public effect!: string;

  @Json()
  public permissions!: readonly string[];

  @Json()
  public resource_types!: readonly string[] | null;

  @Json()
  public principal_types!: readonly string[] | null;

  @Json()
  public actor_types!: readonly string[] | null;

  public scope_type!: string;

  public scope_id!: string;

  @Json()
  public condition!: NonNullable<Policy['when']> | null;

  @Json()
  public fields!: NonNullable<Policy['fields']> | null;

  public reason!: string | null;

  public priority!: number | null;

  @DateTimeColumn()
  public expires_at!: DateTime;

  /** No column: whether the row holds an expires_at, on the rows `hydrateRecords` reads. */
  public expires_at_set?: boolean;

  public created_by!: string | null;

  @DateTimeColumn()
  public created_at!: DateTime;
}
