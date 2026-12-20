import { Connection, DateTime as DT, Model, ModelBase, Primary } from '@spinajs/orm';
import { DateTime } from 'luxon';

/** The OAuth tokens of one identity at one provider; the primary key is (identity, provider). */
@Connection('default')
@Model('authn_provider_token')
export class AuthnProviderToken extends ModelBase<AuthnProviderToken> {
  @Primary({ generated: 'assigned' })
  public identity: string;

  @Primary({ generated: 'assigned' })
  public provider: string;

  public subject: string;

  public access_enc?: string | null;

  // Optional rather than `| null`: @DT() rejects the union, whose design type is Object.
  @DT()
  public access_expires_at?: DateTime;

  public refresh_enc?: string | null;

  public key_id: string;

  /** Space-separated, as OAuth writes a scope list. */
  public scopes: string;

  @DT()
  public revoked_at?: DateTime;

  public revoked_reason?: string | null;

  public version: number;

  @DT()
  public created_at: DateTime;

  @DT()
  public updated_at: DateTime;
}
