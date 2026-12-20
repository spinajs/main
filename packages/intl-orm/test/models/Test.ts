import { TestRelOneToMany } from './TestRelOneToMany.js';
import { Translatable } from './../../src/row.js';
import type { TranslatableRow } from './../../src/row.js';
import { Translate } from './../../src/decorators.js';
import { Primary, Connection, Model, HasMany, ModelBase, Relation } from '@spinajs/orm';

/**
 * Base modele for users used by ACL
 *
 * To add / extend fields simply extend this model and register as default user model in ACL service
 */
@Translatable()
@Connection('default')
@Model('test')
export class Test extends ModelBase {
  declare translate: TranslatableRow['translate'];
  declare setLanguage: TranslatableRow['setLanguage'];

  @Primary()
  public Id: number;

  @Translate()
  public Text: string | null;

  @HasMany(TestRelOneToMany)
  public Data: Relation<TestRelOneToMany, Test>;
}
