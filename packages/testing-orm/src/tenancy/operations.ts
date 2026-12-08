import { ModelBase, RelationType, SingleRelation, extractModelDescriptor } from '@spinajs/orm';
import type { IRelationDescriptor, ISelectQueryBuilder } from '@spinajs/orm';

import type { CheckedModel, IsolationOperationKind } from './options.js';
import { relationsOf, rowsOf, targetOf } from './snapshot.js';
import type { Snapshot, SnapshotRow } from './snapshot.js';
import type { Operation } from './world.js';

export interface Outcome {
  /** `table #key` of each returned row, at any depth, that is not tenant A's. */
  readonly leaked: readonly string[];
  /** Set when a read returned a different set of A's own rows than its keys name. */
  readonly mismatch?: string;
  /** `Name: message` of the error the operation threw. */
  readonly refused?: string;
}

interface Context {
  readonly models: readonly CheckedModel[];
  readonly snap: Snapshot;
  readonly a: string;
  readonly b: string;
}

/** What one operation works on: its model and the keys of A's and B's rows it baits with. */
interface Target {
  readonly m: CheckedModel;
  readonly aKeys: readonly unknown[];
  readonly bKeys: readonly unknown[];
}

const NOTHING: Outcome = { leaked: [] };

const pick = <T>(items: readonly T[], indexes: readonly number[]): T[] => (items.length === 0 ? [] : [...new Set(indexes.map((i) => items[i % items.length]))]);

const sameKeys = (got: readonly unknown[], want: readonly unknown[]): boolean => {
  const norm = (keys: readonly unknown[]) => keys.map(String).sort().join(',');
  return norm(got) === norm(want);
};

function targetFor(operation: Operation, ctx: Context): Target {
  const m = ctx.models[operation.model % ctx.models.length];
  const aRows = rowsOf(ctx.snap, m.table, ctx.a);
  const bRows = rowsOf(ctx.snap, m.table, ctx.b);
  const key = (row: SnapshotRow) => row.values[m.primaryKey];
  return { m, aKeys: pick(aRows, operation.a).map(key), bKeys: pick(bRows, operation.b).map(key) };
}

/** A row's tenant as the snapshot taken before the operation knows it, else as the row itself says. */
function tenantOf(m: CheckedModel, key: string, own: unknown, ctx: Context): string {
  return ctx.snap.get(m.table)?.get(key)?.tenant ?? String(own);
}

/** Every model in `value`, at any depth of its relations, that is an isolated model's row of another tenant. */
function leaksIn(value: unknown, ctx: Context, found: Set<string>, seen: Set<object>): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) leaksIn(item, ctx, found, seen);
    return found;
  }
  if (value instanceof SingleRelation) return leaksIn(value.Value, ctx, found, seen);
  if (!(value instanceof ModelBase) || seen.has(value)) return found;
  seen.add(value);
  const m = ctx.models.find((model) => model.model === value.constructor);
  if (m !== undefined) {
    const key = String(Reflect.get(value, m.primaryKey));
    if (tenantOf(m, key, Reflect.get(value, m.column), ctx) !== ctx.a) found.add(`${m.table} #${key}`);
  }
  for (const name of extractModelDescriptor(value.constructor)?.Relations.keys() ?? []) leaksIn(Reflect.get(value, name), ctx, found, seen);
  return found;
}

const leaks = (value: unknown, ctx: Context): Outcome => ({ leaked: [...leaksIn(value, ctx, new Set(), new Set())] });

function keysOf(rows: unknown, m: CheckedModel): unknown[] {
  const keyOf = (row: unknown): unknown => (typeof row === 'object' && row !== null ? Reflect.get(row, m.primaryKey) : undefined);
  return Array.isArray(rows) ? rows.map(keyOf) : [];
}

/** The leak check, then: the read returned exactly A's rows `want` names. */
function complete(rows: unknown, t: Target, leaked: Outcome): Outcome {
  if (leaked.leaked.length > 0) return leaked;
  const got = keysOf(rows, t.m);
  if (sameKeys(got, t.aKeys)) return NOTHING;
  return { leaked: [], mismatch: `returned ${t.m.table} keys [${got.map(String).join(', ')}], expected exactly its own [${t.aKeys.map(String).join(', ')}]` };
}

function rawLeaks(rows: unknown, m: CheckedModel, ctx: Context): Outcome {
  const leaked: string[] = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (typeof row !== 'object' || row === null) continue;
    const key = String(Reflect.get(row, m.primaryKey));
    if (tenantOf(m, key, Reflect.get(row, m.column), ctx) !== ctx.a) leaked.push(`${m.table} #${key}`);
  }
  return { leaked };
}

/** Populates the first relation of each model down the chain, `depth` levels deep. */
function nest(query: ISelectQueryBuilder, model: object, depth: number): void {
  const [relation] = extractModelDescriptor(model)?.Relations.values() ?? [];
  if (relation === undefined || depth === 0) return;
  query.populate(relation.Name, function () {
    nest(this, relation.TargetModel, depth - 1);
  });
}

const relationOf = (m: CheckedModel, index: number, types: readonly RelationType[]): IRelationDescriptor | undefined => {
  const relations = relationsOf(m).filter((r) => types.includes(r.Type));
  return relations.length === 0 ? undefined : relations[index % relations.length];
};

type Run = (t: Target, operation: Operation, ctx: Context) => Promise<Outcome>;

const READS: Readonly<Partial<Record<IsolationOperationKind, Run>>> = {
  'select-by-key': async ({ m, bKeys }, _o, ctx) => leaks(await m.model.query().where(m.primaryKey, bKeys[0]), ctx),
  'select-in': async (t, _o, ctx) => {
    const rows = await t.m.model.query().whereIn(t.m.primaryKey, [...t.aKeys, ...t.bKeys]);
    return complete(rows, t, leaks(rows, ctx));
  },
  'select-or': async ({ m, aKeys, bKeys }, _o, ctx) =>
    leaks(
      await m.model
        .query()
        .where(m.primaryKey, aKeys[0] ?? bKeys[0])
        .orWhere(m.primaryKey, bKeys[0]),
      ctx,
    ),
  first: async ({ m, bKeys }, _o, ctx) => leaks(await m.model.query().where(m.primaryKey, bKeys[0]).first(), ctx),
  count: async (t) => {
    const count = await t.m.model.query().whereIn(t.m.primaryKey, [...t.aKeys, ...t.bKeys]).selectCount();
    return count === t.aKeys.length ? NOTHING : { leaked: [], mismatch: `counted ${count} rows of ${t.m.table}, expected its own ${t.aKeys.length}` };
  },
  populate: async ({ m, aKeys }, o, ctx) => {
    const relation = relationOf(m, o.relation, [RelationType.One, RelationType.Many, RelationType.ManyToMany]);
    if (relation === undefined || aKeys.length === 0) return NOTHING;
    return leaks(await m.model.query().whereIn(m.primaryKey, [...aKeys]).populate(relation.Name), ctx);
  },
  'populate-nested': async ({ m, aKeys }, _o, ctx) => {
    if (aKeys.length === 0) return NOTHING;
    const query = m.model.query().whereIn(m.primaryKey, [...aKeys]);
    nest(query, m.model, 3);
    return leaks(await query, ctx);
  },
  'where-exist': async ({ m }, o, ctx) => {
    const relation = relationOf(m, o.relation, [RelationType.Many, RelationType.ManyToMany]);
    const target = relation === undefined ? undefined : targetOf(relation, ctx.models);
    if (relation === undefined || target === undefined) return NOTHING;
    const [key] = pick(rowsOf(ctx.snap, target.table, ctx.b), [o.source]).map((row) => row.values[target.primaryKey]);
    if (key === undefined) return NOTHING;
    return leaks(
      await m.model.query().whereExist(relation.Name, function () {
        this.where(target.primaryKey, key);
      }),
      ctx,
    );
  },
  join: async ({ m }, o, ctx) => {
    const relation = relationOf(m, o.relation, [RelationType.One]);
    if (relation === undefined) return NOTHING;
    const left = await m.model.query().leftJoin(relation.Name);
    const inner = await m.model.query().innerJoin(relation.Name);
    return leaks([left, inner], ctx);
  },
  'model-less-select': async (t, _o, ctx) => {
    const rows: unknown = await t.m.driver
      .select()
      .from(t.m.table)
      .whereIn(t.m.primaryKey, [...t.aKeys, ...t.bKeys]);
    return complete(rows, t, rawLeaks(rows, t.m, ctx));
  },
};

function describeError(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
}

/** Runs one operation in tenant A; a thrown error is a refusal, never a leak. */
export async function perform(operation: Operation, models: readonly CheckedModel[], snap: Snapshot, a: string, b: string): Promise<Outcome> {
  const ctx: Context = { models, snap, a, b };
  const t = targetFor(operation, ctx);
  if (t.bKeys.length === 0) return NOTHING;
  try {
    const read = READS[operation.kind];
    return read === undefined ? NOTHING : await read(t, operation, ctx);
  } catch (err) {
    return { leaked: [], refused: describeError(err) };
  }
}
