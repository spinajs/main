import type { Class, Constructor } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';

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

/**
 * A model lifecycle hook. Registered with `@Injectable(ModelHook)` it runs for every model `appliesTo` accepts;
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

  public beforeInsert?(ctx: ModelRowContext): void | Promise<void>;
  public afterInsert?(ctx: ModelRowContext): void | Promise<void>;
  public beforeUpdate?(ctx: ModelRowContext): void | Promise<void>;
  public afterUpdate?(ctx: ModelRowContext): void | Promise<void>;
  public beforeDelete?(ctx: ModelRowContext): void | Promise<void>;
  public afterDelete?(ctx: ModelRowContext): void | Promise<void>;
  public afterLoad?(ctx: ModelRowContext): void | Promise<void>;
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
