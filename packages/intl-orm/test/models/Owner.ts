import { Translatable } from '../../src/row.js';
import type { TranslatableRow } from '../../src/row.js';
import { Translate } from '../../src/decorators.js';
import { Primary, Connection, Model, ModelBase, SingleRelation, BelongsTo } from '@spinajs/orm';
import { Owner2 } from './Owner2.js';

/**
 * Base modele for users used by ACL
 *
 * To add / extend fields simply extend this model and register as default user model in ACL service
 */
@Translatable()
@Connection('default')
@Model('owner')
export class Owner extends ModelBase {
  declare translate: TranslatableRow['translate'];
  declare setLanguage: TranslatableRow['setLanguage'];

  @Primary()
  public Id: number;

  @Translate()
  public Text: string;

  @BelongsTo(Owner2)
  public Owner: SingleRelation<Owner2>;
}
