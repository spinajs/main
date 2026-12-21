import { Translatable } from '../../src/row.js';
import type { TranslatableRow } from '../../src/row.js';
import { Translate } from '../../src/decorators.js';
import { Primary, Connection, Model, ModelBase, BelongsTo, SingleRelation } from '@spinajs/orm';
import { Owner } from './Owner.js';

/**
 * Base modele for users used by ACL
 *
 * To add / extend fields simply extend this model and register as default user model in ACL service
 */
@Translatable()
@Connection('default')
@Model('test2')
export class Test2 extends ModelBase {
  declare translate: TranslatableRow['translate'];
  declare setLanguage: TranslatableRow['setLanguage'];

  @Primary()
  public Id: number;

  @Translate()
  public Text: string;

  @BelongsTo(Owner)
  public Owner: SingleRelation<Owner>;
}
