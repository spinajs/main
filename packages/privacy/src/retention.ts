import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { Log } from '@spinajs/log-common';
import { DeleteQueryBuilder, Orm, SelectQueryBuilder, UpdateQueryBuilder, captureReadScope, createQuery } from '@spinajs/orm';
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
import { ModelRows, valueOf } from './rows.js';
import type { Row } from './rows.js';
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
}

type Write = () => Promise<number>;

interface Planned {
  /** Nullifications on other connections than the model's: committed before its own transaction. */
  readonly elsewhere: { readonly driver: OrmDriver; readonly write: Write }[];
  readonly writes: Write[];
  readonly blanked: unknown[];
  readonly deleted: unknown[];
}

/** A delete expiry first: the blank expiries leave out the rows it deletes. */
function expiriesOf(spec: PersonalModelSpec): Expiry[] {
  const out: Expiry[] = [];
  if (spec.retention) out.push({ ...spec.retention, columns: spec.erase === 'delete' ? 'delete' : spec.columns });
  for (const c of spec.columns) if (c.retention) out.push({ ...c.retention, columns: [c] });
  return out;
}

/** Rule 10 of the cascade plan for the rows a retention deletes: every edge into the model gets nullified, or blocks. */
function inwardEdges(run: Run, spec: PersonalModelSpec): NullifyStep[] {
  const edges = run.graph.edges.filter((e) => e.to === spec.id);
  const blocked = edges.filter((e) => e.nullable !== true);
  if (blocked.length > 0) {
    const what = blocked.map((e) => `${e.from}.${e.column} (${e.nullable === false ? 'references-deleted-rows' : 'unknown-nullability'})`).join(', ');
    throw new PrivacyConfigError(`privacy: retention cannot delete ${spec.id} rows: ${what} reference them; make each key nullable`);
  }
  return edges.map((edge) => ({ model: edge.from, table: run.graph.models.get(edge.from)?.table ?? edge.from, edge }));
}

/** The statements a model's retention writes, for the history refusal; throws for a blocked inward edge. */
function statementsOf(run: Run, spec: PersonalModelSpec): PlannedStatement[] {
  return expiriesOf(spec).flatMap((x): PlannedStatement[] =>
    x.columns === 'delete'
      ? [...inwardEdges(run, spec).map((n) => ({ id: n.model, model: run.rows.model(n.model), columns: [n.edge.column] })), { id: spec.id, model: run.rows.model(spec.id) }]
      : [{ id: spec.id, model: run.rows.model(spec.id), columns: x.columns.map((c) => c.column) }],
  );
}

/** Rows whose `from` column is older than the expiry, paged by key; a NULL `from` never expires. */
async function expiredRows(run: Run, spec: PersonalModelSpec, x: Expiry): Promise<Row[]> {
  const columns = [spec.pk, ...(x.columns === 'delete' ? [] : x.columns.map((c) => c.column))];
  const cutoff = new Date(run.now - x.ms);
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

/** Writes `values` into the rows of `keys`; fails when a filter of the caller kept some of them from the write. */
async function update(run: Run, model: string, keys: readonly unknown[], values: (key: unknown) => Record<string, unknown>, perRow: boolean): Promise<number> {
  let count = 0;
  for (const chunk of perRow ? keys.map((k) => [k]) : run.rows.chunks(keys)) {
    const { query } = createQuery(run.rows.model(model), UpdateQueryBuilder);
    count += (await query.update(values(chunk[0])).whereIn(run.rows.pk(model), chunk)).RowsAffected;
  }
  if (count < keys.length) throw new InvalidOperation(`privacy: retention wrote ${count} of ${keys.length} ${model} rows; a filter of the caller kept the others from the write`);
  return count;
}

async function remove(run: Run, model: string, keys: readonly unknown[]): Promise<number> {
  let count = 0;
  for (const chunk of run.rows.chunks(keys)) {
    const { query } = createQuery(run.rows.model(model), DeleteQueryBuilder);
    count += (await query.whereIn(run.rows.pk(model), chunk)).RowsAffected;
  }
  if (count < keys.length) throw new InvalidOperation(`privacy: retention deleted ${count} of ${keys.length} ${model} rows; a filter of the caller kept the others from the delete`);
  return count;
}

/** Reads every key first, inside the capture read scope, so no filter of the caller hides an expired row. */
async function planModel(run: Run, spec: PersonalModelSpec, driver: OrmDriver): Promise<Planned> {
  const planned: Planned = { elsewhere: [], writes: [], blanked: [], deleted: [] };
  const gone = new Set<string>();
  for (const x of expiriesOf(spec)) {
    const expired = await expiredRows(run, spec, x);
    if (x.columns === 'delete') {
      const keys = expired.map((r) => valueOf(r, spec.pk));
      for (const k of keys) gone.add(run.rows.keyTextOf(spec.id, k));
      if (keys.length === 0) continue;
      for (const n of inwardEdges(run, spec)) {
        const referencing = await nullifyKeys(run.rows, n, new Map([[spec.id, keys]]));
        if (referencing.length === 0) continue;
        const nullify: Write = () => update(run, n.model, referencing, () => ({ [n.edge.column]: null }), false);
        const at = run.rows.driver(n.model);
        if (at === driver) planned.writes.push(nullify);
        else planned.elsewhere.push({ driver: at, write: nullify });
      }
      planned.writes.push(() => remove(run, spec.id, keys));
      planned.deleted.push(...keys);
      continue;
    }
    const columns = x.columns;
    const value = (c: PersonalColumnSpec, key: unknown) => run.registry.erasedValueOf(spec, c, run.rows.keyTextOf(spec.id, key));
    const erased = (key: unknown): Record<string, unknown> => Object.fromEntries(columns.map((c) => [c.column, value(c, key)]));
    // Compared in JS: SQL `<>` never matches NULL, and an `erasedValue: 'unique'` differs per row. Rows already erased are not written again.
    const keys = expired
      .filter((r) => !gone.has(run.rows.keyTextOf(spec.id, valueOf(r, spec.pk))))
      .filter((r) => columns.some((c) => !holds(valueOf(r, c.column), value(c, valueOf(r, spec.pk)))))
      .map((r) => valueOf(r, spec.pk));
    if (keys.length === 0) continue;
    planned.writes.push(() => update(run, spec.id, keys, erased, columns.some((c) => c.erased.kind === 'unique')));
    planned.blanked.push(...keys);
  }
  return planned;
}

async function retainModel(run: Run, spec: PersonalModelSpec, blanked: Record<string, number>, deleted: Record<string, number>): Promise<void> {
  const driver = run.rows.driver(spec.id);
  const planned = await captureReadScope().run(() => planModel(run, spec, driver));
  for (const n of planned.elsewhere) await n.driver.transaction(n.write);
  await driver.transaction(async () => {
    for (const w of planned.writes) await w();
  });
  const texts = (keys: readonly unknown[]): string[] => [...new Set(keys.map((k) => run.rows.keyTextOf(spec.id, k)))];
  const gone = texts(planned.deleted);
  const kept = texts(planned.blanked);
  if (gone.length > 0) deleted[spec.id] = gone.length;
  if (kept.length > 0) blanked[spec.id] = kept.length;
  const keys = [...gone, ...kept];
  if (keys.length === 0) return;
  const told = await tellPrivacyListeners({ type: 'retained', model: spec.id, table: spec.table, keys }, run.log);
  if (told.failures.length > 0) {
    throw new InvalidOperation(`privacy: retention of ${spec.id} is written, but ${told.failures.map((f) => `${f.listener} (${f.error})`).join(', ')} failed on the retained event`);
  }
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * For every personal model with a retention in `scope`: blanks the columns (or deletes the rows of an `erase: 'delete'`
 * model) whose `from` column is older than now - retention, privacy.retention.batch rows per statement. Each model runs
 * in its own transaction and is told to the `retained` listeners (awaited) when it wrote rows. A failing model does not
 * stop the others: the run rejects with RetentionFailed at the end.
 */
export async function applyRetention(options: RetentionOptions): Promise<RetentionResult> {
  const registry = await DI.resolve(PersonalDataRegistry);
  const scope = DI.resolve(PersonalDataScope);
  assertScopePort(scope);
  if (options.scope === 'tenant' && (scope.currentTenant() === undefined || scope.acrossTenants())) {
    throw new PrivacyConfigError('privacy: retention of tenant models runs inside one tenant: runInTenant(id, ...) or a schedule with tenancy: each');
  }
  const batch = (await DI.resolve(Configuration)).get<number>('privacy.retention.batch', 500);
  const rows = new ModelRows(await DI.resolve(Orm), batch);
  const run: Run = { rows, graph: graphFromOrm(rows.models()), registry, batch, now: (options.now ?? new Date()).getTime(), log: DI.resolve(Log, ['privacy']) };
  const models = registry.personalModels().filter((spec) => expiriesOf(spec).length > 0 && scope.isTenantModel(spec.model) === (options.scope === 'tenant'));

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
