import { TestRelOneToMany } from './TestRelOneToMany.js';
import { Translatable } from './../../src/model.js';
import { Translate } from './../../src/decorators.js';
import { Primary, Connection, Model, HasMany, ModelBase, Relation } from '@spinajs/orm';
import { use } from 'typescript-mix';

export interface Test extends Translatable {}

/**
 * Base modele for users used by ACL
 *
 * To add / extend fields simply extend this model and register as default user model in ACL service
 */
@Connection('default')
@Model('test')
export class Test extends ModelBase {
  @use(Translatable) this: any;

  @Primary()
  public Id: number;

  @Translate()
  public Text: string | null;

  @HasMany(TestRelOneToMany)
  public Data: Relation<TestRelOneToMany, Test>;
}
