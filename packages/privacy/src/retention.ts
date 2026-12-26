import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { Log } from '@spinajs/log-common';
import { DeleteQueryBuilder, Orm, SelectQueryBuilder, UpdateQueryBuilder, captureReadScope, createQuery, supportsRowLocks } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

import { nullifyKeys } from './erase.js';
import { PrivacyConfigError } from './errors.js';
import { graphFromOrm } from './graph.js';
import type { RelationGraph } from './graph.js';
import { historyCheck } from './history-check.js';
import type { PlannedStatement } from './history-check.js';
import { tellPrivacyListeners } from './listener.js';
import type { NullifyStep } from './plan.js';
import { PersonalDataRegistry } from './registry.js';
import type { PersonalColumnSpec, PersonalModelSpec } from './registry.js';
import { ModelRows, distinct, valueOf } from './rows.js';
import type { Row } from './rows.js';
import './schema.js';
import { PersonalDataScope, assertScopePort } from './scope.js';
import { holds } from './self-check.js';

export interface RetentionResult {
  /** Rows written per model id; models that wrote none are left out. */
  readonly blanked: Readonly<Record<string, number>>;
  readonly deleted: Readonly<Record<string, number>>;
  /** The error message per model id; the other models still ran. */
  readonly failed: Readonly<Record<string, string>>;
}

/** Thrown after every model ran when some of them failed; `result` holds what the others did. */
export class RetentionFailed extends InvalidOperation {
  constructor(
    message: string,
    public readonly result: RetentionResult,
  ) {
    super(message);
  }
}

export interface RetentionOptions {
  /** 'global': the personal models that are not tenant models; 'tenant': the tenant models, run inside one tenant. */
  readonly scope: 'global' | 'tenant';
  readonly now?: Date;
}

/** One expiry of a model: the columns it blanks, or its whole rows when the model is erased by delete. */
interface Expiry {
  readonly ms: number;
  readonly from: string;
  readonly columns: readonly PersonalColumnSpec[] | 'delete';
}

interface Run {
  readonly rows: ModelRows;
  readonly graph: RelationGraph;
  readonly registry: PersonalDataRegistry;
  readonly batch: number;
  readonly now: number;
  readonly log: Log;
  /** Whether a model's rows lie outside the run: a tenant model on the global run, a global model on a tenant run. */
  readonly outOfReach: (model: string) => boolean;
  readonly scope: RetentionOptions['scope'];
}

type Write = () => Promise<number>;

/** A write in the model's transaction, with the keys it retained. */
type Step = () => Promise<{ readonly blanked?: unknown[]; readonly deleted?: unknown[] }>;

interface Planned {
  /** Nullifications on other connections than the model's: committed before its own transaction. */
  readonly elsewhere: { readonly driver: OrmDriver; readonly write: Write }[];
  readonly steps: Step[];
  /** After the model's transaction, committed or rolled back: the kept rows whose references another connection set to NULL. */
  readonly unlinked: (() => Promise<string[]>)[];
}

const cutoffOf = (run: Run, x: Expiry): Date => new Date(run.now - x.ms);

const keptFrom = (verb: string, count: number, keys: readonly unknown[], model: string, what: string): InvalidOperation =>
  new InvalidOperation(`privacy: retention ${verb} ${count} of ${keys.length} ${model} rows; a filter of the caller kept the others from the ${what}`);

/** A delete expiry first: the blank expiries leave out the rows it deletes. */
export function expiriesOf(spec: PersonalModelSpec): Expiry[] {
  const out: Expiry[] = [];
  if (spec.retention) out.push({ ...spec.retention, columns: spec.erase === 'delete' ? 'delete' : spec.columns });
  for (const c of spec.columns) if (c.retention) out.push({ ...c.retention, columns: [c] });
  return out;
}

/** Rule 10 of the cascade plan for the rows a retention deletes: every edge into the model gets nullified, or blocks. */
function inwardEdges(run: Run, spec: PersonalModelSpec): NullifyStep[] {
  const edges = run.graph.edges.filter((e) => e.to === spec.id);
  const across = edges.filter((e) => run.outOfReach(e.from));
  if (across.length > 0) {
    const what = across.map((e) => `${e.from}.${e.column}`).join(', ');
    const many = across.length > 1;
    throw new PrivacyConfigError(
      run.scope === 'global'
        ? `privacy: retention cannot delete ${spec.id} rows on the global run: the tenant model${many ? 's' : ''} ${what} reference${many ? '' : 's'} them, and the global run reads no tenant's rows; blank ${spec.id} instead (erase: 'blank') or make ${spec.id} a tenant model`
        : `privacy: retention cannot delete ${spec.id} rows inside a tenant: the global model${many ? 's' : ''} ${what} reference${many ? '' : 's'} them, and their keys can name rows of other tenants; blank ${spec.id} instead (erase: 'blank') or make ${many ? 'them tenant models' : `${across[0].from} a tenant model`}`,
    );
  }
  const blocked = edges.filter((e) => e.nullable !== true);
  if (blocked.length > 0) {
    const what = blocked.map((e) => `${e.from}.${e.column} (${e.nullable === false ? 'references-deleted-rows' : 'unknown-nullability'})`).join(', ');
    throw new PrivacyConfigError(`privacy: retention cannot delete ${spec.id} rows: ${what} reference them; make each key nullable`);
  }
  return edges.map((edge) => ({ model: edge.from, table: run.graph.models.get(edge.from)?.table ?? edge.from, edge }));
}

/** As erasure's refusal: a column found NOT NULL once its table was read cannot be blanked to NULL. */
function assertNullable(run: Run, spec: PersonalModelSpec, columns: readonly PersonalColumnSpec[]): void {
  for (const c of columns) {
    if (c.nullable !== undefined || c.erased.kind !== 'value' || c.erased.value !== null) continue;
    const column = run.rows.descriptor(spec.id).Columns.find((d) => d.Name === c.column);
    if (column?.NativeType && !column.Nullable) throw new PrivacyConfigError(`${spec.id}.${c.column}: the column is NOT NULL, so retention needs an erasedValue`);
  }
}

/** The statements a model's retention writes, for the history refusal; throws for a blocked inward edge or a NOT NULL column. */
function statementsOf(run: Run, spec: PersonalModelSpec): PlannedStatement[] {
  for (const x of expiriesOf(spec)) if (x.columns !== 'delete') assertNullable(run, spec, x.columns);
  return expiriesOf(spec).flatMap((x): PlannedStatement[] =>
    x.columns === 'delete'
      ? [...inwardEdges(run, spec).map((n) => ({ id: n.model, model: run.rows.model(n.model), columns: [n.edge.column] })), { id: spec.id, model: run.rows.model(spec.id) }]
      : [{ id: spec.id, model: run.rows.model(spec.id), columns: x.columns.map((c) => c.column) }],
  );
}

/** Rows whose `from` column is older than the expiry, paged by key; a NULL `from` never expires. */
async function expiredRows(run: Run, spec: PersonalModelSpec, x: Expiry): Promise<Row[]> {
  const columns = [spec.pk, ...(x.columns === 'delete' ? [] : x.columns.map((c) => c.column))];
  const cutoff = cutoffOf(run, x);
  const out: Row[] = [];
  let last: unknown;
  for (;;) {
    const { query } = createQuery(run.rows.model(spec.id), SelectQueryBuilder);
    query.withDeleted().withArchived().columns(columns).where(x.from, '<', cutoff);
    if (last !== undefined) query.where(spec.pk, '>', last);
    query.orderBy(spec.pk).take(run.batch);
    const page = await query.asRaw<Row[]>();
    out.push(...page);
    if (page.length < run.batch) return out;
    last = valueOf(page[page.length - 1], spec.pk);
  }
}

/**
 * The rows of `keys` still past the expiry: a concurrent write may have moved their `from` column since the read.
 * `lock`: under READ COMMITTED a later statement of the transaction sees other writers' commits, so the rows read are
 * locked until it ends.
 */
async function stillExpired(run: Run, spec: PersonalModelSpec, x: Expiry, keys: readonly unknown[], columns: readonly string[], lock = false): Promise<Row[]> {
  const out: Row[] = [];
  for (const chunk of run.rows.chunks(keys)) {
    const { query } = createQuery(run.rows.model(spec.id), SelectQueryBuilder);
    query.withDeleted().withArchived().columns([spec.pk, ...columns]).whereIn(spec.pk, chunk).where(x.from, '<', cutoffOf(run, x));
    if (lock) query.forUpdate();
    out.push(...(await query.asRaw<Row[]>()));
  }
  return out;
}

/** Writes `values` into the rows of `keys`, only those still past the expiry `x` when one is given. */
async function update(run: Run, model: string, keys: readonly unknown[], values: (key: unknown) => Record<string, unknown>, perRow: boolean, x?: Expiry): Promise<number> {
  let count = 0;
  for (const chunk of perRow ? keys.map((k) => [k]) : run.rows.chunks(keys)) {
    const { query } = createQuery(run.rows.model(model), UpdateQueryBuilder);
    query.update(values(chunk[0])).whereIn(run.rows.pk(model), chunk);
    if (x) query.where(x.from, '<', cutoffOf(run, x));
    count += (await query).RowsAffected;
  }
  return count;
}

async function nullify(run: Run, n: NullifyStep, keys: readonly unknown[]): Promise<number> {
  const count = await update(run, n.model, keys, () => ({ [n.edge.column]: null }), false);
  if (count < keys.length) throw keptFrom('wrote', count, keys, n.model, 'write');
  return count;
}

async function remove(run: Run, spec: PersonalModelSpec, x: Expiry, keys: readonly unknown[]): Promise<number> {
  let count = 0;
  for (const chunk of run.rows.chunks(keys)) {
    const { query } = createQuery(run.rows.model(spec.id), DeleteQueryBuilder);
    count += (await query.whereIn(spec.pk, chunk).where(x.from, '<', cutoffOf(run, x))).RowsAffected;
  }
  return count;
}

/** As erasure's checkNullified, after the delete: also finds a row written after the referencing keys were read. */
async function checkInward(run: Run, spec: PersonalModelSpec, n: NullifyStep, targets: readonly unknown[]): Promise<void> {
  const pk = run.rows.pk(n.model);
  const left = await run.rows.where(n.model, n.edge.column, targets, [pk]);
  if (left.length > 0) {
    const keys = left.map((r) => run.rows.keyTextOf(n.model, valueOf(r, pk))).join(', ');
    throw new InvalidOperation(`privacy: retention found ${n.model} rows ${keys} still referencing deleted ${spec.id} rows through ${n.edge.column}; a filter of the caller kept them from the write`);
  }
}

/** Reads every key first, inside the capture read scope, so no filter of the caller hides an expired row. */
async function planModel(run: Run, spec: PersonalModelSpec, driver: OrmDriver): Promise<Planned> {
  const planned: Planned = { elsewhere: [], steps: [], unlinked: [] };
  const text = (key: unknown) => run.rows.keyTextOf(spec.id, key);
  const byKey = (rows: readonly Row[]): Map<string, Row> => new Map(rows.map((r) => [text(valueOf(r, spec.pk)), r]));
  const gone = new Set<string>();
  for (const x of expiriesOf(spec)) {
    const expired = await expiredRows(run, spec, x);
    if (x.columns === 'delete') {
      const keys = expired.map((r) => valueOf(r, spec.pk));
      for (const k of keys) gone.add(text(k));
      if (keys.length === 0) continue;
      // `now`: the rows as read just before the write; a non-key edge matches their target values only.
      const inward: { readonly n: NullifyStep; readonly here: boolean; readonly targets: (of: ReadonlySet<string>, now: ReadonlyMap<string, Row>) => unknown[] }[] = [];
      // The rows each nullify on another connection set to NULL: committed before the delete, so only reported.
      const remote = new Map<NullifyStep, Row[]>();
      for (const n of inwardEdges(run, spec)) {
        const byValue = n.edge.toColumn !== spec.pk;
        const here = run.rows.driver(n.model) === driver;
        const targets = (d: ReadonlySet<string>, now: ReadonlyMap<string, Row>) =>
          byValue ? [...now].filter(([k]) => d.has(k)).map(([, r]) => valueOf(r, n.edge.toColumn)) : keys.filter((k) => d.has(text(k)));
        inward.push({ n, here, targets });
        if (here || (await nullifyKeys(run.rows, n, new Map([[spec.id, keys]]))).length === 0) continue;
        // On another connection the nullify commits before the delete, so its keys are read again just before it.
        const fresh = async () => byKey(await stillExpired(run, spec, x, keys, byValue ? [n.edge.toColumn] : []));
        const pk = run.rows.pk(n.model);
        planned.elsewhere.push({
          driver: run.rows.driver(n.model),
          write: async () => {
            const refs = await captureReadScope().run(async () => {
              const now = await fresh();
              return run.rows.where(n.model, n.edge.column, distinct(targets(new Set(now.keys()), now)), [pk, n.edge.column]);
            });
            remote.set(n, refs);
            return nullify(run, n, distinct(refs.map((r) => valueOf(r, pk))));
          },
        });
      }
      planned.steps.push(async () => {
        // Read again in the transaction: only the rows still expired lose their references.
        const toColumns = [...new Set(inward.map((i) => i.n.edge.toColumn).filter((c) => c !== spec.pk))];
        const now = byKey(await captureReadScope().run(() => stillExpired(run, spec, x, keys, toColumns, supportsRowLocks(driver))));
        const due = new Set(now.keys());
        const unlinked = new Map<NullifyStep, Set<string>>();
        for (const { n, targets } of inward.filter((i) => i.here)) {
          const pk = run.rows.pk(n.model);
          const refs = await captureReadScope().run(() => run.rows.where(n.model, n.edge.column, distinct(targets(due, now)), [pk, n.edge.column]));
          if (refs.length > 0) await nullify(run, n, distinct(refs.map((r) => valueOf(r, pk))));
          // The database matches the values (a collation may fold case), so it names the rows that owned the unlinked ones.
          const owners = refs.length === 0 ? [] : await captureReadScope().run(() => run.rows.where(spec.id, n.edge.toColumn, distinct(refs.map((r) => valueOf(r, n.edge.column))), [spec.pk]));
          unlinked.set(n, new Set(owners.map((r) => text(valueOf(r, spec.pk)))));
        }
        const count = await remove(run, spec, x, keys.filter((k) => due.has(text(k))));
        // A row still past the cutoff was kept from the delete; one no longer past it was refreshed since the read.
        if ((await captureReadScope().run(() => stillExpired(run, spec, x, keys, []))).length > 0) throw keptFrom('deleted', count, keys, spec.id, 'delete');
        const left = new Set((await captureReadScope().run(() => run.rows.where(spec.id, spec.pk, keys, [spec.pk]))).map((r) => text(valueOf(r, spec.pk))));
        // A row another writer deleted after the keys were read is not in `due`: not this run's to count or tell.
        const done = new Set(keys.map(text).filter((k) => due.has(k) && !left.has(k)));
        // Refreshed between the read above and the delete, after its references were nullified: this throw rolls them back.
        const relinked = new Set<string>();
        for (const { n } of inward) for (const k of left) if (unlinked.get(n)?.has(k)) relinked.add(k);
        if (relinked.size > 0) {
          throw new InvalidOperation(`privacy: retention of ${spec.id}: rows ${[...relinked].join(', ')} were refreshed after their references were read; rolled back, the next run retries`);
        }
        for (const { n, targets } of inward) await captureReadScope().run(() => checkInward(run, spec, n, targets(done, now)));
        return { deleted: keys.filter((k) => done.has(text(k))) };
      });
      const ours = new Set(keys.map(text));
      planned.unlinked.push(async () => {
        if (remote.size === 0) return [];
        const expiredNow = new Set((await stillExpired(run, spec, x, keys, [])).map((r) => text(valueOf(r, spec.pk))));
        const out: string[] = [];
        for (const [n, refs] of remote) {
          const values = distinct(refs.map((r) => valueOf(r, n.edge.column)));
          const owners = values.length === 0 ? [] : await run.rows.where(spec.id, n.edge.toColumn, values, [spec.pk, n.edge.toColumn]);
          // A row still expired after a rolled-back delete goes in the next run; only a refreshed one keeps no link.
          const kept = owners.filter((r) => ours.has(text(valueOf(r, spec.pk))) && !expiredNow.has(text(valueOf(r, spec.pk))));
          if (kept.length === 0) continue;
          // Picks the referencing rows to name only; the database matched the owners above.
          const held = new Set(kept.map((r) => String(valueOf(r, n.edge.toColumn))));
          const pk = run.rows.pk(n.model);
          const named = refs.filter((r) => held.has(String(valueOf(r, n.edge.column))));
          const refKeys = distinct((named.length > 0 ? named : refs).map((r) => run.rows.keyTextOf(n.model, valueOf(r, pk))));
          out.push(`rows ${distinct(kept.map((r) => text(valueOf(r, spec.pk)))).join(', ')} were refreshed during the run after ${n.model}.${n.edge.column} of rows ${refKeys.join(', ')} on another connection was set to NULL`);
        }
        return out;
      });
      continue;
    }
    const columns = x.columns;
    const value = (c: PersonalColumnSpec, key: unknown) => run.registry.erasedValueOf(spec, c, run.rows.keyTextOf(spec.id, key));
    const erased = (key: unknown): Record<string, unknown> => Object.fromEntries(columns.map((c) => [c.column, value(c, key)]));
    // Compared in JS: SQL `<>` never matches NULL, and an `erasedValue: 'unique'` differs per row. Rows already erased are not written again.
    const unerased = (r: Row) => columns.some((c) => !holds(valueOf(r, c.column), value(c, valueOf(r, spec.pk))));
    const keys = expired
      .filter((r) => !gone.has(text(valueOf(r, spec.pk))))
      .filter(unerased)
      .map((r) => valueOf(r, spec.pk));
    if (keys.length === 0) continue;
    planned.steps.push(async () => {
      const count = await update(run, spec.id, keys, erased, columns.some((c) => c.erased.kind === 'unique'), x);
      // A row refreshed since the read is left out; a row still past the cutoff and unerased was kept from the write.
      const expiredNow = await captureReadScope().run(() => stillExpired(run, spec, x, keys, columns.map((c) => c.column)));
      if (expiredNow.some(unerased)) throw keptFrom('wrote', count, keys, spec.id, 'write');
      return { blanked: expiredNow.map((r) => valueOf(r, spec.pk)) };
    });
  }
  return planned;
}

async function retainModel(run: Run, spec: PersonalModelSpec, blanked: Record<string, number>, deleted: Record<string, number>): Promise<void> {
  const driver = run.rows.driver(spec.id);
  const planned = await captureReadScope().run(() => planModel(run, spec, driver));
  const unlinked = (): Promise<string[]> =>
    captureReadScope().run(async () => {
      const out: string[] = [];
      for (const check of planned.unlinked) out.push(...(await check()));
      return out;
    });
  let done: Awaited<ReturnType<Step>>[];
  try {
    for (const n of planned.elsewhere) await n.driver.transaction(n.write);
    done = await driver.transaction(async () => {
      const out: Awaited<ReturnType<Step>>[] = [];
      for (const step of planned.steps) out.push(await step());
      return out;
    });
  } catch (err) {
    // A nullify on another connection committed before the failure; its loss is reported with it.
    const lost = await unlinked();
    if (lost.length > 0) throw new InvalidOperation(`${messageOf(err)}; ${lost.join('; ')}; restore those references by hand`);
    throw err;
  }
  const texts = (keys: readonly unknown[]): string[] => [...new Set(keys.map((k) => run.rows.keyTextOf(spec.id, k)))];
  const gone = texts(done.flatMap((d) => d.deleted ?? []));
  const kept = texts(done.flatMap((d) => d.blanked ?? []));
  if (gone.length > 0) deleted[spec.id] = gone.length;
  if (kept.length > 0) blanked[spec.id] = kept.length;
  const keys = [...gone, ...kept];
  const problems: string[] = [];
  if (keys.length > 0) {
    const told = await tellPrivacyListeners({ type: 'retained', model: spec.id, table: spec.table, keys }, run.log);
    if (told.failures.length > 0) problems.push(`${told.failures.map((f) => `${f.listener} (${f.error})`).join(', ')} failed on the retained event`);
  }
  const lost = await unlinked();
  if (lost.length > 0) problems.push(`${lost.join('; ')}; restore those references by hand`);
  if (problems.length > 0) throw new InvalidOperation(`privacy: retention of ${spec.id} is written, but ${problems.join('; ')}`);
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The models a run of `retention` covers, after refusals 1f and a tenant run outside one tenant. */
export function retainedModels(registry: PersonalDataRegistry, scope: PersonalDataScope, retention: RetentionOptions['scope']): PersonalModelSpec[] {
  assertScopePort(scope);
  if (retention === 'tenant' && (scope.currentTenant() === undefined || scope.acrossTenants())) {
    throw new PrivacyConfigError('privacy: retention of tenant models runs inside one tenant: runInTenant(id, ...), --tenant <id> or a schedule with tenancy: each');
  }
  return registry.personalModels().filter((spec) => expiriesOf(spec).length > 0 && scope.isTenantModel(spec.model) === (retention === 'tenant'));
}

/**
 * For every personal model with a retention in `scope`: blanks the columns (or deletes the rows of an `erase: 'delete'`
 * model) whose `from` column is older than now - retention, privacy.retention.batch rows per statement. Each model runs
 * in its own transaction and is told to the `retained` listeners (awaited) when it wrote rows. A failing model does not
 * stop the others: the run rejects with RetentionFailed at the end.
 */
export async function applyRetention(options: RetentionOptions): Promise<RetentionResult> {
  const registry = await DI.resolve(PersonalDataRegistry);
  const scope = DI.resolve(PersonalDataScope);
  const models = retainedModels(registry, scope, options.scope);
  const batch = (await DI.resolve(Configuration)).get<number>('privacy.retention.batch');
  const rows = new ModelRows(await DI.resolve(Orm), batch);
  const run: Run = { rows, graph: graphFromOrm(rows.models()), registry, batch, now: (options.now ?? new Date()).getTime(),
    log: DI.resolve(Log, ['privacy']),
    scope: options.scope,
    outOfReach: (model) => scope.isTenantModel(rows.model(model)) !== (options.scope === 'tenant'),
  };

  const blanked: Record<string, number> = {};
  const deleted: Record<string, number> = {};
  const failed: Record<string, string> = {};
  const statements: PlannedStatement[] = [];
  for (const spec of models) {
    try {
      statements.push(...statementsOf(run, spec));
    } catch (err) {
      failed[spec.id] = messageOf(err);
    }
  }
  await historyCheck(statements, 'retention');

  for (const spec of models.filter((m) => failed[m.id] === undefined)) {
    try {
      await retainModel(run, spec, blanked, deleted);
    } catch (err) {
      run.log.warn(err instanceof Error ? err : new Error(messageOf(err)), `privacy: retention of ${spec.id} failed`);
      failed[spec.id] = messageOf(err);
    }
  }
  const result: RetentionResult = { blanked, deleted, failed };
  if (Object.keys(failed).length > 0) throw new RetentionFailed(`privacy: retention failed for ${Object.entries(failed).map(([model, reason]) => `${model} (${reason})`).join('; ')}`, result);
  return result;
}

/** Runs `applyRetention` for a scheduled task and puts the result on the run, a failed run's too: the scheduler keeps a successful run's only. */
export async function scheduledRetention(ctx: { result(data: unknown): void }, scope: RetentionOptions['scope']): Promise<RetentionResult> {
  try {
    const out = await applyRetention({ scope });
    ctx.result(out);
    return out;
  } catch (err) {
    if (err instanceof RetentionFailed) ctx.result(err.result);
    throw err;
  }
}
