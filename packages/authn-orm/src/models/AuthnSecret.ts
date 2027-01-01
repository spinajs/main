import { Connection, DateTime as DT, Model, ModelBase, Primary } from '@spinajs/orm';
import { DateTime } from 'luxon';

@Connection('default')
@Model('authn_secret')
export class AuthnSecret extends ModelBase<AuthnSecret> {
  @Primary({ generated: 'assigned' })
  public id: string;

  public identity: string;

  public purpose: string;

  /** Hex SHA-256 of a random secret, or of identity, purpose and value for a secret the caller chose. */
  public secret_hash: string;

  @DT()
  public expires_at: DateTime;

  @DT({ nullable: true })
  public used_at: DateTime | null;

  @DT()
  public created_at: DateTime;
}
