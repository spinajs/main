import { ConstraintViolation, InsertBehaviour, ModelBase, RelationType, SingleRelation, UniqueViolation, extractModelDescriptor } from '@spinajs/orm';
import type { IRelationDescriptor, ISelectQueryBuilder } from '@spinajs/orm';

import type { CheckedModel, IsolationOperationKind, IsolationReadKind, IsolationWriteKind } from './options.js';
import { relationsOf, rowsOf, sameValue, targetOf, tenantText } from './snapshot.js';
import type { Snapshot, SnapshotRow } from './snapshot.js';
import type { Operation } from './world.js';

export interface Outcome {
  /** Whether a statement ran (or threw other than on a constraint); false when the world gave the kind nothing to run on. */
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
  return ctx.snap.get(m.table)?.get(key)?.tenant ?? tenantText(own);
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
  const m = ctx.models.find((model) => model.table === descriptor?.TableName && model.connection === (descriptor.Connection ?? 'default'));
  if (m !== undefined) {
    const key = String(Reflect.get(value, m.primaryKey));
    if (tenantOf(m, key, Reflect.get(value, m.column), ctx) !== ctx.a) found.add(`${m.table} #${key}`);
  }
  for (const name of descriptor?.Relations.keys() ?? []) leaksIn(Reflect.get(value, name), ctx, found, seen);
  return found;
}

const leaks = (value: unknown, ctx: Context): Verdict => ({ leaked: [...leaksIn(value, ctx, new Set(), new Set())] });

const isRow = (row: unknown): row is Readonly<Record<string, unknown>> => typeof row === 'object' && row !== null;

const rowsIn = (rows: unknown): Readonly<Record<string, unknown>>[] => (Array.isArray(rows) ? rows.filter(isRow) : []);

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
    if (!(JOINED_TENANT in row)) throw new Error(`tenantIsolation: a join of ${m.table} returned no ${JOINED_TENANT} column, so its joined rows cannot be checked`);
    const tenant = row[JOINED_TENANT];
    if (tenant !== null && tenant !== undefined && tenantText(tenant) !== ctx.a) leaked.push(`${joined.target.table} joined to ${m.table} #${String(Reflect.get(row, m.primaryKey))}`);
  }
  return { leaked };
}

/** The keys of A's rows of `m` whose belongs-to key names a row of A: what an inner join inside A returns. */
function innerJoinKeys(m: CheckedModel, { relation, target }: Joined, ctx: Context): unknown[] {
  const key = relation.PrimaryKey || target.primaryKey;
  const own = new Set(rowsOf(ctx.snap, target.table, ctx.a).map((row) => String(row.values[key])));
  return rowsOf(ctx.snap, m.table, ctx.a)
    .filter((row) => own.has(String(row.values[relation.ForeignKey])))
    .map((row) => row.values[m.primaryKey]);
}

function joinQuery(method: 'leftJoin' | 'innerJoin', m: CheckedModel, joined: Joined): PromiseLike<unknown> {
  // Only a select callback brings a joined column into the row; a bare join selects the model's own columns.
  const selectTenant = function (this: ISelectQueryBuilder) {
    this.select(joined.target.column, JOINED_TENANT);
  };
  const query = m.model.query().select('*');
  const noCondition = () => undefined;
  return (method === 'leftJoin' ? query.leftJoin(joined.relation.Name, noCondition, selectTenant) : query.innerJoin(joined.relation.Name, noCondition, selectTenant)).asRaw<unknown>();
}

/** One statement, ready to run: `query` builds and runs it, `check` judges what it returned. */
interface Prepared {
  readonly query: () => PromiseLike<unknown>;
  readonly check: (rows: unknown) => Verdict;
}

/**
 * Prepares one statement of a kind, or returns undefined when the world gives the kind nothing to run on. Only `query`
 * may throw a refusal: an error while preparing or in `check` is the kit's own and fails the property.
 */
type Step = (t: Target, o: Operation, ctx: Context) => Prepared | undefined;

const leaking = (query: () => PromiseLike<unknown>, ctx: Context): Prepared => ({ query, check: (rows) => leaks(rows, ctx) });

const joinStep =
  (method: 'leftJoin' | 'innerJoin', check: (rows: unknown, m: CheckedModel, joined: Joined, ctx: Context) => Verdict): Step =>
  ({ m }, o, ctx) => {
    const joined = joinedOf(m, o, ctx);
    return joined === undefined ? undefined : { query: () => joinQuery(method, m, joined), check: (rows) => check(rows, m, joined, ctx) };
  };

const READS: Readonly<Record<IsolationReadKind, readonly Step[]>> = {
  'select-by-key': [({ m, bKeys }, _o, ctx) => leaking(() => m.model.query().where(m.primaryKey, bKeys[0]), ctx)],
  'select-in': [({ m, aKeys, bKeys }, _o, ctx) => ({ query: () => m.model.query().whereIn(m.primaryKey, [...aKeys, ...bKeys]), check: (rows) => complete(rows, m, aKeys, leaks(rows, ctx)) })],
  'select-or': [({ m, aKeys, bKeys }, _o, ctx) => leaking(() => m.model.query().where(m.primaryKey, aKeys[0] ?? bKeys[0]).orWhere(m.primaryKey, bKeys[0]), ctx)],
  first: [({ m, bKeys }, _o, ctx) => leaking(() => m.model.query().where(m.primaryKey, bKeys[0]).first(), ctx)],
  count: [
    ({ m, aKeys, bKeys }) => ({
      query: () => m.model.query().whereIn(m.primaryKey, [...aKeys, ...bKeys]).selectCount(),
      check: (count) => (count === aKeys.length ? CLEAN : { leaked: [], mismatch: `counted ${String(count)} rows of ${m.table}, expected its own ${aKeys.length}` }),
    }),
  ],
  populate: [
    ({ m, aKeys }, o, ctx) => {
      const relation = relationOf(m, o.relation, [RelationType.One, RelationType.Many, RelationType.ManyToMany]);
      return relation === undefined || aKeys.length === 0 ? undefined : leaking(() => m.model.query().whereIn(m.primaryKey, [...aKeys]).populate(relation.Name), ctx);
    },
  ],
  'populate-nested': [
    ({ m, aKeys }, _o, ctx) =>
      aKeys.length === 0
        ? undefined
        : leaking(() => {
            const query = m.model.query().whereIn(m.primaryKey, [...aKeys]);
            nest(query, m.model, 3);
            return query;
          }, ctx),
  ],
  // The bait is a related row of B: inside A no row has one, so the read returns nothing.
  'where-exist': [
    ({ m }, o, ctx) => {
      const relation = relationOf(m, o.relation, [RelationType.Many, RelationType.ManyToMany]);
      const target = relation === undefined ? undefined : targetOf(relation, ctx.models);
      if (relation === undefined || target === undefined) return undefined;
      const [key] = pick(rowsOf(ctx.snap, target.table, ctx.b), [o.source]).map((row) => row.values[target.primaryKey]);
      if (key === undefined) return undefined;
      return {
        query: () =>
          m.model.query().whereExist(relation.Name, function () {
            this.where(target.primaryKey, key);
          }),
        check: (rows) => complete(rows, m, [], leaks(rows, ctx)),
      };
    },
  ],
  join: [
    joinStep('leftJoin', (rows, m, joined, ctx) => joinLeaks(rows, m, joined, ctx)),
    joinStep('innerJoin', (rows, m, joined, ctx) => complete(rows, m, innerJoinKeys(m, joined, ctx), joinLeaks(rows, m, joined, ctx))),
  ],
  'model-less-select': [({ m, aKeys, bKeys }, _o, ctx) => ({ query: () => m.driver.select().from(m.table).whereIn(m.primaryKey, [...aKeys, ...bKeys]), check: (rows) => complete(rows, m, aKeys, rawLeaks(rows, m, ctx)) })],
};

/** A write is judged by the snapshot after it (changedRows), not by what it returns. */
const written = (query: () => PromiseLike<unknown>): Prepared => ({ query, check: () => CLEAN });

const belongsToKeys = (m: CheckedModel): string[] => relationsOf(m).filter((r) => r.Type === RelationType.One).map((r) => r.ForeignKey);

/** The keys on `m` that a relation of another isolated model names: a has-many's foreign key, a junction's two keys. */
const keysNamedOn = (m: CheckedModel, models: readonly CheckedModel[]): string[] =>
  models.flatMap((other) =>
    relationsOf(other).flatMap((r) => {
      if (r.Type === RelationType.Many && targetOf(r, models) === m) return [r.ForeignKey];
      if (r.Type === RelationType.ManyToMany && r.JunctionModel === m.model) return [r.JunctionModelSourceModelFKey_Name, r.JunctionModelTargetModelFKey_Name].filter((key) => key !== undefined);
      return [];
    }),
  );

/** The column a write sets: one no key, tenant, relation, soft-delete, archive, version or unique index depends on. */
function valueColumn(m: CheckedModel, ctx: Context): string | undefined {
  const { descriptor } = m;
  const reserved = new Set([m.primaryKey, m.column, descriptor.SoftDelete?.DeletedAt, descriptor.Archived?.ArchivedAt, descriptor.VersionColumn, ...belongsToKeys(m), ...keysNamedOn(m, ctx.models)]);
  return descriptor.Columns.find((c) => !reserved.has(c.Name) && !c.PrimaryKey && !m.unique.has(c.Name) && !c.Ignore && !c.Virtual && !c.Aggregate && !c.IsForeignKey)?.Name;
}

/** A non-null value of `column` that no targeted row of B holds: a write that leaves B's value as it was hides a leak. */
function valueFor(m: CheckedModel, column: string, bKeys: readonly unknown[], o: Operation, ctx: Context): unknown {
  const held = bKeys.map((key) => ctx.snap.get(m.table)?.get(String(key))?.values[column]);
  const candidates = rowsOf(ctx.snap, m.table)
    .map((row) => row.values[column])
    .filter((value) => value !== null && value !== undefined && !held.some((h) => sameValue(h, value)));
  return candidates.length === 0 ? undefined : candidates[o.source % candidates.length];
}

const updating =
  (targets: (t: Target) => readonly unknown[], run: (t: Target, values: Record<string, unknown>) => PromiseLike<unknown>): Step =>
  (t, o, ctx) => {
    const column = valueColumn(t.m, ctx);
    if (column === undefined) return undefined;
    const value = valueFor(t.m, column, targets(t), o, ctx);
    return value === undefined ? undefined : written(() => run(t, { [column]: value }));
  };

interface Reference {
  readonly column: string;
  readonly table: string;
  readonly key: string;
}

/** The columns of `m` that name a row of another isolated model: its belongs-to keys and the keys a has-many names on it. */
function referencesOf(m: CheckedModel, models: readonly CheckedModel[]): Reference[] {
  const own = relationsOf(m).flatMap((r) => {
    const target = r.Type === RelationType.One ? targetOf(r, models) : undefined;
    return target === undefined ? [] : [{ column: r.ForeignKey, table: target.table, key: r.PrimaryKey || target.primaryKey }];
  });
  const named = models.flatMap((other) => relationsOf(other).flatMap((r) => (r.Type === RelationType.Many && targetOf(r, models) === m ? [{ column: r.ForeignKey, table: other.table, key: r.PrimaryKey || other.primaryKey }] : [])));
  return [...own, ...named];
}

/** Whether each reference of the row is empty or names a row of A: a key that names no row of A would be refused for itself. */
function ownKeys(m: CheckedModel, row: SnapshotRow, ctx: Context): boolean {
  return referencesOf(m, ctx.models).every(({ column, table, key }) => {
    const value = row.values[column];
    return value === null || value === undefined || rowsOf(ctx.snap, table, ctx.a).some((own) => sameValue(own.values[key], value));
  });
}

/** A row of A to copy, among those whose foreign keys stay inside A. */
const sourceOf = (m: CheckedModel, o: Operation, ctx: Context): SnapshotRow | undefined =>
  pick(
    rowsOf(ctx.snap, m.table, ctx.a).filter((row) => ownKeys(m, row, ctx)),
    [o.source],
  )[0];

const without = (values: Readonly<Record<string, unknown>>, ...names: string[]): Record<string, unknown> => Object.fromEntries(Object.entries(values).filter(([name]) => !names.includes(name)));

/** Inserts a copy of a row of A; skipped on a table with a unique index besides the key, which the copy would hit. */
const inserting =
  (row: (m: CheckedModel, source: SnapshotRow, ctx: Context) => Record<string, unknown>): Step =>
  ({ m }, o, ctx) => {
    const source = sourceOf(m, o, ctx);
    return source === undefined || m.unique.size > 0 ? undefined : written(() => m.model.insert(row(m, source, ctx)));
  };

const WRITES: Readonly<Record<IsolationWriteKind, readonly Step[]>> = {
  update: [updating(({ bKeys }) => bKeys, ({ m, aKeys, bKeys }, values) => m.model.update(values).whereIn(m.primaryKey, [...aKeys, ...bKeys]))],
  'update-or': [
    updating(
      ({ bKeys }) => [bKeys[0]],
      ({ m, aKeys, bKeys }, values) =>
        m.model
          .update(values)
          .where(m.primaryKey, aKeys[0] ?? bKeys[0])
          .orWhere(m.primaryKey, bKeys[0]),
    ),
  ],
  delete: [({ m, aKeys, bKeys }) => written(() => m.model.destroy().whereIn(m.primaryKey, [...aKeys, ...bKeys]))],
  insert: [inserting((m, source) => without(source.values, m.primaryKey, m.column))],
  'insert-foreign-tenant': [inserting((m, source, ctx) => ({ ...without(source.values, m.primaryKey), [m.column]: ctx.b }))],
  upsert: [
    ({ m, bKeys }, o, ctx) => {
      const bRow = ctx.snap.get(m.table)?.get(String(bKeys[0]));
      // Every belongs-to key, also one whose target model is not listed: B's key would be refused for itself.
      const foreign = [...new Set([...belongsToKeys(m), ...referencesOf(m, ctx.models).map((r) => r.column)])].filter((key) => bRow !== undefined && key in bRow.values);
      const source = sourceOf(m, o, ctx);
      const column = valueColumn(m, ctx);
      const value = column === undefined ? undefined : valueFor(m, column, [bKeys[0]], o, ctx);
      // Without a new value a conflict update that leaves the tenant column out would write B's row back unchanged.
      if (bRow === undefined || column === undefined || value === undefined || (foreign.length > 0 && source === undefined)) return undefined;
      // B's row under its own key, as A's: its foreign keys from A's row, since B's name rows a tenant layer refuses first.
      const row = { ...bRow.values, ...Object.fromEntries(foreign.map((key) => [key, source?.values[key]])), [m.column]: ctx.a, [column]: value };
      // A model instance: its upsert takes the key as the conflict target, the static one the unique columns only.
      return written(() => new m.model(row).insert(InsertBehaviour.InsertOrUpdate));
    },
  ],
  'model-less-update': [
    updating(
      ({ bKeys }) => bKeys,
      ({ m, aKeys, bKeys }, values) =>
        m.driver
          .update()
          .in(m.table)
          .update(values)
          .whereIn(m.primaryKey, [...aKeys, ...bKeys]),
    ),
  ],
  'model-less-delete': [
    ({ m, aKeys, bKeys }) =>
      written(() =>
        m.driver
          .del()
          .from(m.table)
          .whereIn(m.primaryKey, [...aKeys, ...bKeys]),
      ),
  ],
  // A's rows handed to B: changedRows() sees them as new rows of B.
  'update-tenant': [({ m, aKeys }, _o, ctx) => (aKeys.length === 0 ? undefined : written(() => m.model.update({ [m.column]: ctx.b }).whereIn(m.primaryKey, [...aKeys])))],
  'model-less-update-tenant': [
    ({ m, aKeys }, _o, ctx) =>
      aKeys.length === 0
        ? undefined
        : written(() =>
            m.driver
              .update()
              .in(m.table)
              .update({ [m.column]: ctx.b })
              .whereIn(m.primaryKey, [...aKeys]),
          ),
  ],
};

const STEPS: Readonly<Record<IsolationOperationKind, readonly Step[]>> = { ...READS, ...WRITES };

function describeError(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
}

/** Runs one operation in tenant A, judging each statement before the next runs; a thrown statement is a refusal. */
export async function perform(operation: Operation, models: readonly CheckedModel[], snap: Snapshot, a: string, b: string): Promise<Outcome> {
  const ctx: Context = { models, snap, a, b };
  const t = targetFor(operation, ctx);
  if (t.bKeys.length === 0) return SKIPPED;
  let ran = false;
  for (const prepare of STEPS[operation.kind]) {
    const prepared = prepare(t, operation, ctx);
    if (prepared === undefined) break;
    ran = true;
    let rows: unknown;
    try {
      rows = await prepared.query();
    } catch (err) {
      // A constraint error is a refusal too, but checks nothing: the operation does not count as run, so a kind that
      // only ever trips a constraint drops out of `ran`.
      const constrained = err instanceof UniqueViolation || err instanceof ConstraintViolation;
      return { ran: ran && !constrained, leaked: [], refused: describeError(err) };
    }
    const verdict = prepared.check(rows);
    if (verdict.leaked.length > 0 || verdict.mismatch !== undefined) return { ran, ...verdict };
  }
  return { ran, leaked: [] };
}
