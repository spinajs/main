export class CreateTodoDto {
  /**
   * @minLength 1
   * @maxLength 200
   */
  public title: string;

  constructor(data: Partial<CreateTodoDto>) {
    Object.assign(this, data);
  }
}
