import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';

@Connection('default')
@Model('todos')
export class Todo extends ModelBase<Todo> {
  @Primary()
  public Id: number;

  public Title: string;
}
