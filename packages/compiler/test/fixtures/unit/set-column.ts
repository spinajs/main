import { Model, ModelBase, Primary, Set } from '@spinajs/orm';

@Model('tagged')
export class Tagged extends ModelBase<Tagged> {
  @Primary() public Id: number;
  @Set() public Labels: string[];
  public Extra: string[];
  public Unique: globalThis.Set<string>;
}
