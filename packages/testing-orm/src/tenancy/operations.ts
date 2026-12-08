import { ModelBase, RelationType, SingleRelation, extractModelDescriptor } from '@spinajs/orm';
import type { IRelationDescriptor, ISelectQueryBuilder } from '@spinajs/orm';

import type { CheckedModel, IsolationOperationKind } from './options.js';
import { relationsOf, rowsOf, targetOf } from './snapshot.js';
import type { Snapshot, SnapshotRow } from './snapshot.js';
import type { Operation } from './world.js';

export interface Outcome {
  /** Whether a statement ran (or threw); false when the world gave the kind nothing to run on. */
  readonly ran: boolean;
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

type Verdict = Omit<Outcome, 'ran'>;

const CLEAN: Verdict = { leaked: [] };
const SKIPPED: Outcome = { ran: false, leaked: [] };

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
  const descriptor = extractModelDescriptor(value.constructor);
  // By table, not by class: a discrimination map hydrates a row of the table as another class.
  const m = ctx.models.find((model) => model.table === descriptor?.TableName);
  if (m !== undefined) {
    const key = String(Reflect.get(value, m.primaryKey));
    if (tenantOf(m, key, Reflect.get(value, m.column), ctx) !== ctx.a) found.add(`${m.table} #${key}`);
  }
  for (const name of descriptor?.Relations.keys() ?? []) leaksIn(Reflect.get(value, name), ctx, found, seen);
  return found;
}

const leaks = (value: unknown, ctx: Context): Verdict => ({ leaked: [...leaksIn(value, ctx, new Set(), new Set())] });

const isRow = (row: unknown): row is object => typeof row === 'object' && row !== null;

const rowsIn = (rows: unknown): object[] => (Array.isArray(rows) ? rows.filter(isRow) : []);

/** The leak check, then: the read returned exactly the rows of A `want` names. */
function complete(rows: unknown, m: CheckedModel, want: readonly unknown[], leaked: Verdict): Verdict {
  if (leaked.leaked.length > 0) return leaked;
  const got = rowsIn(rows).map((row): unknown => Reflect.get(row, m.primaryKey));
  if (sameKeys(got, want)) return CLEAN;
  return { leaked: [], mismatch: `returned ${m.table} keys [${got.map(String).join(', ')}], expected exactly its own [${want.map(String).join(', ')}]` };
}

function rawLeaks(rows: unknown, m: CheckedModel, ctx: Context): Verdict {
  const leaked: string[] = [];
  for (const row of rowsIn(rows)) {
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

const JOINED_TENANT = '__isoJoinedTenant';

interface Joined {
  readonly relation: IRelationDescriptor;
  readonly target: CheckedModel;
}

function joinedOf(m: CheckedModel, o: Operation, ctx: Context): Joined | undefined {
  const relation = relationOf(m, o.relation, [RelationType.One]);
  const target = relation === undefined ? undefined : targetOf(relation, ctx.models);
  return relation === undefined || target === undefined ? undefined : { relation, target };
}

/** The own rows of `m` a join returned that are not A's, and each joined row that is not A's. */
function joinLeaks(rows: unknown, m: CheckedModel, joined: Joined, ctx: Context): Verdict {
  const leaked = [...rawLeaks(rows, m, ctx).leaked];
  for (const row of rowsIn(rows)) {
    const tenant: unknown = Reflect.get(row, JOINED_TENANT);
    if (tenant !== null && tenant !== undefined && (typeof tenant === 'string' ? tenant : JSON.stringify(tenant)) !== ctx.a) leaked.push(`${joined.target.table} joined to ${m.table} #${String(Reflect.get(row, m.primaryKey))}`);
  }
  return { leaked };
}

/** The keys of A's rows of `m` whose belongs-to key names a row of A: what an inner join inside A returns. */
function innerJoinKeys(m: CheckedModel, { relation, target }: Joined, ctx: Context): unknown[] {
  const targets = ctx.snap.get(target.table);
  return rowsOf(ctx.snap, m.table, ctx.a)
    .filter((row) => targets?.get(String(row.values[relation.ForeignKey]))?.tenant === ctx.a)
    .map((row) => row.values[m.primaryKey]);
}

function joinQuery(method: 'leftJoin' | 'innerJoin', m: CheckedModel, joined: Joined | undefined): PromiseLike<unknown> | undefined {
  if (joined === undefined) return undefined;
  // Only a select callback brings a joined column into the row; a bare join selects the model's own columns.
  const selectTenant = function (this: ISelectQueryBuilder) {
    this.select(joined.target.column, JOINED_TENANT);
  };
  const query = m.model.query().select('*');
  const noCondition = () => undefined;
  return (method === 'leftJoin' ? query.leftJoin(joined.relation.Name, noCondition, selectTenant) : query.innerJoin(joined.relation.Name, noCondition, selectTenant)).asRaw<unknown>();
}

/**
 * One statement of a kind: `query` builds and runs it (undefined when the world gives it nothing to run on), `check`
 * judges what it returned. Only `query` may throw a refusal: an error in `check` is the kit's own and fails the property.
 */
interface Step {
  readonly query: (t: Target, o: Operation, ctx: Context) => PromiseLike<unknown> | undefined;
  readonly check: (rows: unknown, t: Target, o: Operation, ctx: Context) => Verdict;
}

const step = (query: Step['query'], check: Step['check'] = (rows, _t, _o, ctx) => leaks(rows, ctx)): Step => ({ query, check });

const joinStep = (method: 'leftJoin' | 'innerJoin', check: (rows: unknown, m: CheckedModel, joined: Joined, ctx: Context) => Verdict): Step =>
  step(
    ({ m }, o, ctx) => joinQuery(method, m, joinedOf(m, o, ctx)),
    (rows, { m }, o, ctx) => {
      const joined = joinedOf(m, o, ctx);
      return joined === undefined ? CLEAN : check(rows, m, joined, ctx);
    },
  );

const READS: Readonly<Partial<Record<IsolationOperationKind, readonly Step[]>>> = {
  'select-by-key': [step(({ m, bKeys }) => m.model.query().where(m.primaryKey, bKeys[0]))],
  'select-in': [step(({ m, aKeys, bKeys }) => m.model.query().whereIn(m.primaryKey, [...aKeys, ...bKeys]), (rows, t, _o, ctx) => complete(rows, t.m, t.aKeys, leaks(rows, ctx)))],
  'select-or': [step(({ m, aKeys, bKeys }) => m.model.query().where(m.primaryKey, aKeys[0] ?? bKeys[0]).orWhere(m.primaryKey, bKeys[0]))],
  first: [step(({ m, bKeys }) => m.model.query().where(m.primaryKey, bKeys[0]).first())],
  count: [
    step(
      ({ m, aKeys, bKeys }) => m.model.query().whereIn(m.primaryKey, [...aKeys, ...bKeys]).selectCount(),
      (count, { m, aKeys }) => (count === aKeys.length ? CLEAN : { leaked: [], mismatch: `counted ${String(count)} rows of ${m.table}, expected its own ${aKeys.length}` }),
    ),
  ],
  populate: [
    step(({ m, aKeys }, o) => {
      const relation = relationOf(m, o.relation, [RelationType.One, RelationType.Many, RelationType.ManyToMany]);
      return relation === undefined || aKeys.length === 0 ? undefined : m.model.query().whereIn(m.primaryKey, [...aKeys]).populate(relation.Name);
    }),
  ],
  'populate-nested': [
    step(({ m, aKeys }) => {
      if (aKeys.length === 0) return undefined;
      const query = m.model.query().whereIn(m.primaryKey, [...aKeys]);
      nest(query, m.model, 3);
      return query;
    }),
  ],
  'where-exist': [
    step(({ m }, o, ctx) => {
      const relation = relationOf(m, o.relation, [RelationType.Many, RelationType.ManyToMany]);
      const target = relation === undefined ? undefined : targetOf(relation, ctx.models);
      if (relation === undefined || target === undefined) return undefined;
      const [key] = pick(rowsOf(ctx.snap, target.table, ctx.b), [o.source]).map((row) => row.values[target.primaryKey]);
      if (key === undefined) return undefined;
      return m.model.query().whereExist(relation.Name, function () {
        this.where(target.primaryKey, key);
      });
    }),
  ],
  join: [
    joinStep('leftJoin', (rows, m, joined, ctx) => joinLeaks(rows, m, joined, ctx)),
    joinStep('innerJoin', (rows, m, joined, ctx) => complete(rows, m, innerJoinKeys(m, joined, ctx), joinLeaks(rows, m, joined, ctx))),
  ],
  'model-less-select': [
    step(
      ({ m, aKeys, bKeys }) => m.driver.select().from(m.table).whereIn(m.primaryKey, [...aKeys, ...bKeys]),
      (rows, t, _o, ctx) => complete(rows, t.m, t.aKeys, rawLeaks(rows, t.m, ctx)),
    ),
  ],
};

/** The column a write sets: neither the key, the tenant column, a foreign key nor a soft-delete or archive column. */
function valueColumn(m: CheckedModel): string | undefined {
  const reserved = new Set([m.primaryKey, m.column, m.descriptor.SoftDelete?.DeletedAt, m.descriptor.Archived?.ArchivedAt, ...relationsOf(m).map((r) => r.ForeignKey)]);
  return m.descriptor.Columns.map((c) => c.Name).find((name) => !reserved.has(name));
}

const without = (values: Readonly<Record<string, unknown>>, ...names: string[]): Record<string, unknown> => Object.fromEntries(Object.entries(values).filter(([name]) => !names.includes(name)));

/** What a write works with: the column it sets, A's row it copies the value from, and a row of B it baits with. */
interface Written {
  readonly column: string;
  readonly source: SnapshotRow;
  readonly bRow: SnapshotRow;
}

function writtenOf({ m }: Target, o: Operation, ctx: Context): Written | undefined {
  const column = valueColumn(m);
  const aRows = rowsOf(ctx.snap, m.table, ctx.a);
  const bRows = rowsOf(ctx.snap, m.table, ctx.b);
  if (column === undefined || aRows.length === 0 || bRows.length === 0) return undefined;
  return { column, source: aRows[o.source % aRows.length], bRow: bRows[o.b[0] % bRows.length] };
}

const valueOf = (w: Written): Record<string, unknown> => ({ [w.column]: w.source.values[w.column] });

/** A write is judged by the snapshot after it (changedRows), not by what it returns. */
const write = (run: (t: Target, w: Written, ctx: Context) => PromiseLike<unknown>): readonly Step[] => [
  step(
    (t, o, ctx) => {
      const w = writtenOf(t, o, ctx);
      return w === undefined ? undefined : run(t, w, ctx);
    },
    () => CLEAN,
  ),
];

const WRITES: Readonly<Partial<Record<IsolationOperationKind, readonly Step[]>>> = {
  update: write(({ m, aKeys, bKeys }, w) => m.model.update(valueOf(w)).whereIn(m.primaryKey, [...aKeys, ...bKeys])),
  'update-or': write(({ m, aKeys, bKeys }, w) =>
    m.model
      .update(valueOf(w))
      .where(m.primaryKey, aKeys[0] ?? bKeys[0])
      .orWhere(m.primaryKey, bKeys[0]),
  ),
  delete: write(({ m, aKeys, bKeys }) => m.model.destroy().whereIn(m.primaryKey, [...aKeys, ...bKeys])),
  insert: write(({ m }, w) => m.model.insert(without(w.source.values, m.primaryKey, m.column))),
  'insert-foreign-tenant': write(({ m }, w, ctx) => m.model.insert({ ...without(w.source.values, m.primaryKey), [m.column]: ctx.b })),
  upsert: write(({ m }, w, ctx) =>
    m.model
      .insert({ ...w.bRow.values, [m.column]: ctx.a, ...valueOf(w) })
      .onDuplicate(m.primaryKey)
      .update([w.column]),
  ),
  'model-less-update': write(({ m, aKeys, bKeys }, w) =>
    m.driver
      .update()
      .in(m.table)
      .update(valueOf(w))
      .whereIn(m.primaryKey, [...aKeys, ...bKeys]),
  ),
  'model-less-delete': write(({ m, aKeys, bKeys }) =>
    m.driver
      .del()
      .from(m.table)
      .whereIn(m.primaryKey, [...aKeys, ...bKeys]),
  ),
};

function describeError(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
}

/** Runs one operation in tenant A, judging each statement before the next runs; a thrown statement is a refusal. */
export async function perform(operation: Operation, models: readonly CheckedModel[], snap: Snapshot, a: string, b: string): Promise<Outcome> {
  const ctx: Context = { models, snap, a, b };
  const t = targetFor(operation, ctx);
  if (t.bKeys.length === 0) return SKIPPED;
  let ran = false;
  for (const { query, check } of READS[operation.kind] ?? WRITES[operation.kind] ?? []) {
    let rows: unknown;
    try {
      const pending = query(t, operation, ctx);
      if (pending === undefined) break;
      ran = true;
      rows = await pending;
    } catch (err) {
      return { ran: true, leaked: [], refused: describeError(err) };
    }
    const verdict = check(rows, t, operation, ctx);
    if (verdict.leaked.length > 0 || verdict.mismatch !== undefined) return { ran, ...verdict };
  }
  return { ran, leaked: [] };
}
