import { Model, ModelBase, Primary } from '@spinajs/orm';
import { Other } from '../vendor/other/index.js';

@Other.Model({ archived: true })
@Model('products')
export class Product extends ModelBase<Product> {
  @Primary() public Id: number;
}

@Other.Model({ archived: true })
export abstract class Archived<T> extends ModelBase<T> {
  @Primary() public Id: number;
}
