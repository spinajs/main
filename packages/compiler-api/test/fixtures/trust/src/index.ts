/**
 * A builder the application wrote and marked itself.
 * @spinajs query select
 */
export class Builder<T> {
  rows: T[] = [];

  /** @spinajs authz-scope accessible */
  scoped(): this {
    return this;
  }
}

export class NumberBuilder extends Builder<number> {}
