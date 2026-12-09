import { Injectable } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import type { ModelBase } from './model.js';

/**
 * Decides which registered connection a lookup by name gets. Register an implementation with
 * `@Injectable(ConnectionRouter)` before the Orm resolves; the last one registered is used.
 */
export abstract class ConnectionRouter {
  /** The connection name a query on `model` runs on; `base` is the model's own `@Connection`, or the name asked for. */
  public abstract route(model: Class<ModelBase> | undefined, base: string): string;

  /**
   * False for a model whose table is not on its own connection: the boot table read then keeps the model's declared
   * columns and reports no missing table.
   */
  public hasOwnTable(_model: Class<ModelBase>): boolean {
    return true;
  }
}

@Injectable(ConnectionRouter)
export class DefaultConnectionRouter extends ConnectionRouter {
  public route(_model: Class<ModelBase> | undefined, base: string): string {
    return base;
  }
}
