import { Primary, Connection, Model, ModelBase, BelongsTo, SingleRelation } from '@spinajs/orm';
import { Owner } from './Owner.js';

/** A model without a `@Translate()` column whose relation points to a translated model. */
@Connection('default')
@Model('test2')
export class Related extends ModelBase {
  @Primary()
  public Id: number;

  public Text: string;

  @BelongsTo(Owner)
  public Owner: SingleRelation<Owner>;
}
