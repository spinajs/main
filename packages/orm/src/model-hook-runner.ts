import { DI } from '@spinajs/di';
import type { Class, Constructor } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';

import type { QueryBuilder } from './builders/base.js';
import type { OrmDriver } from './driver.js';
import type { InsertBehaviour } from './interfaces.js';
import type { ModelBase } from './model.js';
import { ModelHook } from './model-hooks.js';
import type { ModelBulkContext, ModelBulkOperation, ModelHookEvent, ModelHookSource, ModelHookTarget, ModelRowContext, ModelRowEvent, ModelRowHook, ModelRowOperation } from './model-hooks.js';
import { hasDeclaredHooks, hookTypesOf, methodHooksOf } from './model-hook-registry.js';
import type { MethodHook } from './model-hook-registry.js';
import { snapshotValue } from './snapshot.js';

const EVENTS: Readonly<Record<ModelRowOperation, readonly [ModelRowEvent | undefined, ModelRowEvent]>> = {
  insert: ['beforeInsert', 'afterInsert'],
  update: ['beforeUpdate', 'afterUpdate'],
  archive: ['beforeUpdate', 'afterUpdate'],
  delete: ['beforeDelete', 'afterDelete'],
  'soft-delete': ['beforeDelete', 'afterDelete'],
  load: [undefined, 'afterLoad'],
};

interface Participant {
  readonly order: number;
  readonly hook?: ModelHook;
  readonly method?: MethodHook;
}

interface HookedRow {
  readonly participants: readonly Participant[];
  readonly target: Omit<ModelRowContext, 'event'>;
}

const orderOf = (order: number): number => (Number.isFinite(order) ? order : 0);

const handles = (hook: ModelHook, events: readonly ModelHookEvent[]): boolean => events.some((event) => typeof hook[event] === 'function');

/** No hook registered (a class, a factory or a value) and none declared on any model: the path of an application without hooks. */
const noHooks = (): boolean => !DI.check(ModelHook) && !DI.has(ModelHook) && !hasDeclaredHooks();

// A list for a context is not cached by DI, so callers resolve it once per model of a call.
const registeredFor = (model: ModelHookTarget): ModelHook[] => DI.resolve(Array.ofType(ModelHook).for<ModelHookTarget>(model));

/**
 * Registered hooks, then hooks attached with `@ModelHooks()`, then hook methods; the stable sort keeps that among equal orders.
 * A registered hook its `appliesTo` rejects still runs when it is attached to the model.
 */
function participantsOf(model: Class<ModelBase>, events: readonly ModelHookEvent[]): Participant[] {
  const list: Participant[] = [];
  const seen = new Set<unknown>();
  for (const hook of registeredFor(model)) {
    if (!handles(hook, events) || !hook.appliesTo(model)) continue;
    seen.add(hook.constructor);
    list.push({ order: orderOf(hook.order), hook });
  }
  for (const type of hookTypesOf(model)) {
    if (seen.has(type)) continue;
    seen.add(type);
    const hook = DI.resolve(type);
    if (handles(hook, events)) list.push({ order: orderOf(hook.order), hook });
  }
  for (const method of methodHooksOf(model)) {
    if (events.includes(method.event)) list.push({ order: method.order, method });
  }
  return list.sort((a, b) => a.order - b.order);
}

async function call(participant: Participant, event: ModelRowEvent, ctx: ModelRowContext): Promise<void> {
  if (participant.hook !== undefined) {
    await participant.hook[event]?.(ctx);
    return;
  }
  const method = participant.method;
  if (method === undefined || method.event !== event) return;
  const fn: unknown = Reflect.get(ctx.instance, method.name);
  if (typeof fn !== 'function') throw new InvalidOperation(`${ctx.model.name}.${String(method.name)} is declared as a ${event} hook and is not a method`);
  await (fn as ModelRowHook).call(ctx.instance, ctx);
}

export class RowHooks {
  /** What the snapshot of each instance held for its changed held columns before the write. */
  private readonly heldBaselines = new Map<ModelBase, ReadonlyMap<string, unknown>>();

  constructor(
    private readonly operation: ModelRowOperation,
    private readonly rows: readonly HookedRow[],
    public readonly transactional: boolean,
  ) {}

  public async before(): Promise<void> {
    const [event] = EVENTS[this.operation];
    if (event !== undefined) await this.run(event);
  }

  public async after(): Promise<void> {
    try {
      await this.run(EVENTS[this.operation][1]);
    } catch (err) {
      this.restoreHeld();
      throw err;
    }
  }

  /** The changed columns the hooks of `instance` hold out of its row statement. Ask before the write takes its snapshot. */
  public heldColumns(instance: ModelBase): ReadonlySet<string> {
    const named = this.namedColumns(instance);
    if (named.size === 0) return named;

    const baseline = instance.Snapshot?.Columns;
    const changed = instance
      .changeSet()
      .map((c) => c.Column)
      .filter((column) => named.has(column));
    // A default of a model never loaded is no change the caller made: a retry must not store it.
    const defaulted = new Set(baseline === undefined ? instance.defaultedColumns() : []);
    this.heldBaselines.set(instance, new Map(changed.filter((column) => !defaulted.has(column)).map((column) => [column, baseline?.get(column)])));

    return new Set(changed);
  }

  /** The held columns of `instance` count as stored although its row got no statement; another unwritten change stays one. */
  public settleHeld(instance: ModelBase): void {
    for (const column of this.heldBaselines.get(instance)?.keys() ?? []) {
      const converter = instance.ModelDescriptor?.Columns.find((c) => c.Name === column)?.Converter;
      instance.Snapshot?.Columns.set(column, snapshotValue(Reflect.get(instance, column), converter));
    }
  }

  // The row is written and its snapshot taken, but a hook may not have stored its column: it stays a change, so a retry stores it.
  private restoreHeld(): void {
    for (const [instance, baseline] of this.heldBaselines) {
      for (const [column, value] of baseline) instance.Snapshot?.Columns.set(column, value);
    }
  }

  private namedColumns(instance: ModelBase): ReadonlySet<string> {
    const held = new Set<string>();
    for (const row of this.rows) {
      if (row.target.instance !== instance) continue;
      const ctx: ModelRowContext = { ...row.target, event: 'beforeUpdate' };
      for (const participant of row.participants) {
        for (const column of participant.hook?.heldColumns?.(ctx) ?? []) held.add(column);
      }
    }
    return held;
  }

  // Row after row, hook after hook: a hook may write inside the caller's transaction, so hooks never run in parallel.
  private async run(event: ModelRowEvent): Promise<void> {
    for (const row of this.rows) {
      const ctx: ModelRowContext = { ...row.target, event };
      for (const participant of row.participants) await call(participant, event, ctx);
    }
  }
}

/** The hooks of `operation` for `instances`; `undefined` when none applies, which is the path of an application without hooks. */
export function rowHooks(operation: ModelRowOperation, source: ModelHookSource, driver: OrmDriver, instances: readonly ModelBase[], behaviour?: InsertBehaviour): RowHooks | undefined {
  if (instances.length === 0 || noHooks()) return undefined;

  const events = EVENTS[operation].filter((event): event is ModelRowEvent => event !== undefined);
  const byModel = new Map<Constructor<ModelBase>, readonly Participant[]>();
  const rows: HookedRow[] = [];
  for (const instance of instances) {
    const model = instance.constructor as Constructor<ModelBase>;
    const participants = byModel.get(model) ?? participantsOf(model, events);
    byModel.set(model, participants);
    if (participants.length > 0) rows.push({ participants, target: { operation, source, model, instance, driver, behaviour } });
  }
  if (rows.length === 0) return undefined;

  const transactional = [...byModel].some(([model, participants]) => participants.some((p) => p.hook?.transactional?.(operation, model) === true));
  return new RowHooks(operation, rows, transactional);
}

/** Before hooks, the write, after hooks; in a transaction of their own only when a hook asks and none is open. */
export async function withRowHooks<R>(hooks: RowHooks | undefined, driver: OrmDriver, write: () => Promise<R>): Promise<R> {
  if (hooks === undefined) return await write();
  const run = async (): Promise<R> => {
    await hooks.before();
    const result = await write();
    await hooks.after();
    return result;
  };
  // Never a savepoint: inside the caller's transaction the hooks share it as it is.
  return hooks.transactional && driver.Transactions.Current === undefined ? await driver.transaction(run) : await run();
}

const BULK_EVENTS: readonly ModelHookEvent[] = ['beforeBulk', 'afterBulk'];

export class BulkHooks {
  constructor(
    private readonly hooks: readonly ModelHook[],
    private readonly target: Omit<ModelBulkContext, 'event'>,
    public readonly transactional: boolean,
  ) {}

  public async before(): Promise<void> {
    const ctx: ModelBulkContext = { ...this.target, event: 'beforeBulk' };
    for (const hook of this.hooks) await hook.beforeBulk?.(ctx);
  }

  public async after(result: unknown): Promise<void> {
    const ctx: ModelBulkContext = { ...this.target, event: 'afterBulk' };
    for (const hook of this.hooks) await hook.afterBulk?.(ctx, result);
  }
}

/**
 * The bulk hooks of a model write statement. `undefined` for a builder that is no write (`operation` is undefined),
 * has no model or is the statement of an instance write, and when no hook applies.
 */
export function bulkHooks(query: QueryBuilder, operation: ModelBulkOperation | undefined): BulkHooks | undefined {
  const model = query.Model;
  if (operation === undefined || model === undefined || query.Context.instanceWrite === true || noHooks()) return undefined;

  const hooks = participantsOf(model, BULK_EVENTS).flatMap((p) => (p.hook === undefined ? [] : [p.hook]));
  if (hooks.length === 0) return undefined;

  const transactional = hooks.some((hook) => hook.transactional?.(operation, model) === true);
  return new BulkHooks(hooks, { operation, model, query, driver: query.Driver, relation: query.Context.relationSync }, transactional);
}

/** `beforeBulk`, the statement with its query middlewares, `afterBulk`; in a transaction of their own only when a hook asks and none is open. */
export async function withBulkHooks<R>(hooks: BulkHooks, driver: OrmDriver, statement: () => Promise<R>): Promise<R> {
  const run = async (): Promise<R> => {
    await hooks.before();
    const result = await statement();
    await hooks.after(result);
    return result;
  };
  // Never a savepoint: inside the caller's transaction the hooks share it as it is.
  return hooks.transactional && driver.Transactions.Current === undefined ? await driver.transaction(run) : await run();
}
