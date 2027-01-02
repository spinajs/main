import { Connection, DateTime as DT, Int64, Model, ModelBase, Primary } from '@spinajs/orm';
import { DateTime } from 'luxon';

/** One MFA step of an identity; the primary key is (identity, step). */
@Connection('default')
@Model('authn_mfa')
export class AuthnMfa extends ModelBase<AuthnMfa> {
  @Primary({ generated: 'assigned' })
  public identity: string;

  @Primary({ generated: 'assigned' })
  public step: string;

  public secret_enc: string;

  /** Hex SHA-256 of `secret_enc`: `confirm` compares this, since TEXT is not comparable on MSSQL and case-blind on MySQL. */
  public secret_hash: string;

  public key_id: string;

  @DT({ nullable: true })
  public confirmed_at: DateTime | null;

  @Int64('number')
  public last_step: number | null;

  @DT()
  public created_at: DateTime;
}
