import { DI } from '@spinajs/di';
import type { Class, Constructor } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';

import type { OrmDriver } from './driver.js';
import type { InsertBehaviour } from './interfaces.js';
import type { ModelBase } from './model.js';
import { ModelHook } from './model-hooks.js';
import type { ModelHookSource, ModelRowContext, ModelRowEvent, ModelRowHook, ModelRowOperation } from './model-hooks.js';
import { hasDeclaredHooks, hookTypesOf, methodHooksOf } from './model-hook-registry.js';
import type { MethodHook } from './model-hook-registry.js';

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

const handles = (hook: ModelHook, events: readonly ModelRowEvent[]): boolean => events.some((event) => typeof hook[event] === 'function');

/** App-wide hooks, then hooks attached with `@ModelHooks()`, then hook methods; the stable sort keeps that among equal orders. */
function participantsOf(model: Class<ModelBase>, events: readonly ModelRowEvent[], appWide: readonly ModelHook[]): Participant[] {
  const list: Participant[] = [];
  const seen = new Set<unknown>();
  for (const hook of appWide) {
    seen.add(hook.constructor);
    if (handles(hook, events) && hook.appliesTo(model)) list.push({ order: orderOf(hook.order), hook });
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
    await this.run(EVENTS[this.operation][1]);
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
  if (instances.length === 0) return undefined;
  const appWide = DI.resolve(Array.ofType(ModelHook));
  if (appWide.length === 0 && !hasDeclaredHooks()) return undefined;

  const events = EVENTS[operation].filter((event): event is ModelRowEvent => event !== undefined);
  const byModel = new Map<Constructor<ModelBase>, readonly Participant[]>();
  const rows: HookedRow[] = [];
  for (const instance of instances) {
    const model = instance.constructor as Constructor<ModelBase>;
    const participants = byModel.get(model) ?? participantsOf(model, events, appWide);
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
  return hooks.transactional && driver.CurrentTransaction === undefined ? await driver.transaction(run) : await run();
}
