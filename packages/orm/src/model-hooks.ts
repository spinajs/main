import type { Class, Constructor } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';

import type { QueryBuilder } from './builders/base.js';
import type { RelationSyncOrigin } from './builder-context.js';
import type { OrmDriver } from './driver.js';
import type { InsertBehaviour } from './interfaces.js';
import type { ModelBase } from './model.js';
import { addMethodHook, attachHookTypes } from './model-hook-registry.js';

export type ModelRowEvent = 'beforeInsert' | 'afterInsert' | 'beforeUpdate' | 'afterUpdate' | 'beforeDelete' | 'afterDelete' | 'afterLoad';

/** `archive` fires the update events, `soft-delete` the delete events. */
export type ModelRowOperation = 'insert' | 'update' | 'archive' | 'delete' | 'soft-delete' | 'load';

export type ModelHookSource = 'instance' | 'static' | 'unit-of-work' | 'select';

export interface ModelRowContext<M extends ModelBase = ModelBase> {
  readonly event: ModelRowEvent;
  readonly operation: ModelRowOperation;
  readonly source: ModelHookSource;
  readonly model: Constructor<M>;
  readonly instance: M;
  /** The statement's connection; a transaction open on it in this async context is the one the write joins. */
  readonly driver: OrmDriver;
  readonly behaviour?: InsertBehaviour;
}

export type ModelRowHook<M extends ModelBase = ModelBase> = (ctx: ModelRowContext<M>) => void | Promise<void>;

/** A soft delete is an update of a `@SoftDelete` model that gives its deleted-at column a value. */
export type ModelBulkOperation = 'insert' | 'update' | 'delete' | 'soft-delete';

export type ModelBulkEvent = 'beforeBulk' | 'afterBulk';

export type ModelHookEvent = ModelRowEvent | ModelBulkEvent;

export interface ModelBulkContext {
  readonly event: ModelBulkEvent;
  readonly operation: ModelBulkOperation;
  readonly model: Constructor<ModelBase>;
  /** The statement, complete; `writeStatementOf(ctx.query)` narrows it to its builder. */
  readonly query: QueryBuilder;
  /** The statement's connection; a transaction open on it in this async context is the one the statement joins. */
  readonly driver: OrmDriver;
  /** `query.Context.relationSync`: the relation list whose `sync()` built this update or delete. */
  readonly relation: RelationSyncOrigin | undefined;
}

/** What the `when` of a `ModelHook` registration gets: the concrete class of the written or loaded model. */
export type ModelHookTarget = Class<ModelBase>;

/**
 * A model lifecycle hook. Registered with `@Injectable(ModelHook)` it runs for every model `appliesTo` accepts;
 * registered with `@Injectable(ModelHook, { when })` it is built and asked only for the models `when` accepts;
 * attached with `@ModelHooks()` it runs for that model and its subclasses.
 */
export abstract class ModelHook {
  /** Lower runs first, in the before and the after event alike; equal orders keep registration order. */
  public order = 0;

  /** Asked with the concrete class of each instance. Not asked for a hook attached with `@ModelHooks()`. */
  public appliesTo(_model: Class<ModelBase>): boolean {
    return true;
  }

  /** True puts the write and its hooks in one transaction when none is open; inside one they join it. */
  public transactional?(operation: ModelRowOperation, model: Class<ModelBase>): boolean;

  /**
   * Columns of this row the hook stores itself: the row statement of `update()`, `archive()` and `save()` leaves them
   * out, and a change of one still runs the update hooks. Store them in `afterUpdate`: it is skipped for a hook that
   * names a column when the statement wrote no row. Asked after the before-update hooks, of a hook that has an update event.
   */
  public heldColumns?(ctx: ModelRowContext): readonly string[];

  public beforeInsert?(ctx: ModelRowContext): void | Promise<void>;
  public afterInsert?(ctx: ModelRowContext): void | Promise<void>;
  public beforeUpdate?(ctx: ModelRowContext): void | Promise<void>;
  public afterUpdate?(ctx: ModelRowContext): void | Promise<void>;
  public beforeDelete?(ctx: ModelRowContext): void | Promise<void>;
  public afterDelete?(ctx: ModelRowContext): void | Promise<void>;
  public afterLoad?(ctx: ModelRowContext): void | Promise<void>;
  /** Before a model write that has no instance, ahead of every query middleware. May change `ctx.query`; a throw aborts the statement. */
  public beforeBulk?(ctx: ModelBulkContext): void | Promise<void>;
  /** After that write and after every query middleware. `result` is what the driver returned, never rows. */
  public afterBulk?(ctx: ModelBulkContext, result: unknown): void | Promise<void>;
}

export interface ModelHookMethodOptions {
  /** Position among the hooks of the event, as `ModelHook.order`. */
  order?: number;
}

export type ModelHookMethodDecorator = <M extends ModelBase>(target: M, name: string | symbol) => void;

function methodHook(event: ModelRowEvent, decorator: string, options: ModelHookMethodOptions | undefined): ModelHookMethodDecorator {
  const order = options?.order ?? 0;
  if (!Number.isFinite(order)) throw new InvalidArgument(`${decorator}: order must be a finite number, got ${String(order)}`);
  return (target, name) => {
    // A static method's target is the class: the hook is called on the instance, so only instance methods qualify.
    if (typeof target === 'function') throw new InvalidArgument(`${decorator} decorates an instance method; ${String(name)} is static`);
    addMethodHook(target.constructor, { event, name, order });
  };
}

export function BeforeInsert(options?: ModelHookMethodOptions): ModelHookMethodDecorator {
  return methodHook('beforeInsert', '@BeforeInsert()', options);
}

export function AfterInsert(options?: ModelHookMethodOptions): ModelHookMethodDecorator {
  return methodHook('afterInsert', '@AfterInsert()', options);
}

export function BeforeUpdate(options?: ModelHookMethodOptions): ModelHookMethodDecorator {
  return methodHook('beforeUpdate', '@BeforeUpdate()', options);
}

export function AfterUpdate(options?: ModelHookMethodOptions): ModelHookMethodDecorator {
  return methodHook('afterUpdate', '@AfterUpdate()', options);
}

export function BeforeDelete(options?: ModelHookMethodOptions): ModelHookMethodDecorator {
  return methodHook('beforeDelete', '@BeforeDelete()', options);
}

export function AfterDelete(options?: ModelHookMethodOptions): ModelHookMethodDecorator {
  return methodHook('afterDelete', '@AfterDelete()', options);
}

export function AfterLoad(options?: ModelHookMethodOptions): ModelHookMethodDecorator {
  return methodHook('afterLoad', '@AfterLoad()', options);
}

/** Attaches hook classes to a model and its subclasses; each is resolved through DI. */
export function ModelHooks(...hooks: Constructor<ModelHook>[]): (target: Class<ModelBase>) => void {
  return (target) => {
    if (hooks.length === 0) throw new InvalidArgument(`@ModelHooks() on ${target.name} names no hook`);
    const wrong = hooks.find((hook) => !(hook.prototype instanceof ModelHook));
    if (wrong !== undefined) throw new InvalidArgument(`@ModelHooks() on ${target.name}: ${wrong.name} does not extend ModelHook`);
    attachHookTypes(target, hooks);
  };
}
