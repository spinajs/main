import { Translatable } from '../../src/row.js';
import type { TranslatableRow } from '../../src/row.js';
import { Translate } from '../../src/decorators.js';
import { Primary, Connection, Model, ModelBase } from '@spinajs/orm';

/**
 * Base modele for users used by ACL
 *
 * To add / extend fields simply extend this model and register as default user model in ACL service
 */
@Translatable()
@Connection('default')
@Model('owner2')
export class Owner2 extends ModelBase {
  declare translate: TranslatableRow['translate'];
  declare setLanguage: TranslatableRow['setLanguage'];

  @Primary()
  public Id: number;

  @Translate()
  public Text: string;

  
}
