import { DI } from '@spinajs/di';
import { DeleteQueryBuilder, UpdateQueryBuilder, captureReadScope, createQuery } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import type { Log } from '@spinajs/log-common';

import { ErasureFailed, PrivacyConfigError } from './errors.js';
import { subjectRows } from './export.js';
import type { SubjectRows } from './export.js';
import type { GraphEdge, RelationGraph } from './graph.js';
import { historyCheck } from './history-check.js';
import type { PlannedStatement } from './history-check.js';
import { listenerConnections, tellPrivacyListeners } from './listener.js';
import type { ErasureReport, ErasureStepReport, ListenersOutcome } from './listener.js';
import type { ErasurePlan, NullifyStep } from './plan.js';
import { subjectErased } from './registry.js';
import type { PersonalDataRegistry } from './registry.js';
import { distinct, valueOf } from './rows.js';
import type { ModelRows } from './rows.js';
import { PersonalDataScope } from './scope.js';
import type { ErasureScope } from './scope.js';
import { checkBlanked, checkDeleted, checkNullified } from './self-check.js';

export interface EraseOptions {
  /** Erase although a personal model is reached by no subject's plan. */
  readonly allowUnreachable?: boolean;
  /** Run the refusals and collect the keys, then report the counts without writing or telling listeners. */
  readonly dryRun?: boolean;
}

export interface Erasure {
  readonly rows: ModelRows;
  readonly registry: PersonalDataRegistry;
  readonly graph: RelationGraph;
  readonly plan: ErasurePlan;
  readonly subject: string;
  readonly key: unknown;
  readonly scope: ErasureScope;
  readonly log: Pick<Log, 'warn'>;
}

type Action = ErasureStepReport['action'];

export interface Write {
  readonly model: string;
  readonly action: Action;
  readonly keys: readonly unknown[];
  /** undefined: nothing is written (a shared outward row). */
  readonly run?: () => Promise<number>;
  readonly check?: () => Promise<void>;
}

/** Every model the erasure reads or writes: its steps, the models it nullifies and the outward ones. */
export const touchedModels = (plan: ErasurePlan): string[] => [...new Set([...plan.steps.map((s) => s.model), ...plan.nullify.map((n) => n.model), ...plan.outward.map((o) => o.model)])];

/** The columns erasure blanks in `model`; a `delete` model's too, for its rows reached outward. */
function blankedColumns(e: Erasure, model: string): readonly string[] {
  return e.registry.personal(e.rows.model(model))?.columns.map((c) => c.column) ?? [];
}

const blankedModels = (plan: ErasurePlan): string[] => [...plan.steps.filter((s) => s.action === 'blank').map((s) => s.model), ...plan.outward.map((o) => o.model)];

/**
 * The NOT NULL part of refusal 1c, for the blanked models among `models`. A column whose table info was not read yet
 * passes: a schema-mode model's columns are read at the first statement inside a tenant.
 */
function notNullRefusal(e: Erasure, models: ReadonlySet<string>): void {
  for (const model of new Set(blankedModels(e.plan).filter((m) => models.has(m)))) {
    const spec = e.registry.personal(e.rows.model(model));
    for (const c of spec?.columns ?? []) {
      if (c.nullable !== undefined || c.erased.kind !== 'value' || c.erased.value !== null) continue;
      const column = e.rows.descriptor(model).Columns.find((x) => x.Name === c.column);
      if (column?.NativeType && !column.Nullable) throw new PrivacyConfigError(`${model}.${c.column}: the column is NOT NULL, so erasure needs an erasedValue`);
    }
  }
}

/** Refusals 1a-1d and the key refusal, before any read of the person's rows. */
export async function refusals(e: Erasure, options: EraseOptions): Promise<void> {
  const { plan, graph, rows } = e;
  if (plan.blocked.length > 0) {
    const what = plan.blocked.map((b) => `${b.model}${b.edge ? `.${b.edge.column}` : ''} (${b.reason})`).join(', ');
    const scope = DI.resolve(PersonalDataScope);
    const unread = [...new Set(plan.blocked.filter((b) => b.reason === 'unknown-nullability' && scope.placed(rows.model(b.model))).map((b) => b.model))];
    const cause = unread.length > 0 ? `. The columns of ${unread.join(', ')} were not read, so the nullability of their keys is unknown; a schema-mode tenant model's columns are read from an active tenant's schema` : '';
    throw new PrivacyConfigError(`privacy: erasure of ${e.subject} is blocked by ${what}; make each key nullable, mark its model erase: 'delete', or break the cycle${cause}`);
  }
  if (plan.unreachable.length > 0 && options.allowUnreachable !== true) {
    throw new PrivacyConfigError(`privacy: no data subject's plan reaches the personal models ${plan.unreachable.join(', ')}; declare their relations, or erase with allowUnreachable`);
  }
  const keyless = touchedModels(plan).filter((m) => graph.models.get(m)?.pk === '');
  if (keyless.length > 0) throw new PrivacyConfigError(`privacy: ${keyless.join(', ')} has no single-column primary key; erasure writes rows by one key column`);

  const blanked = blankedModels(plan);
  notNullRefusal(e, new Set(blanked));

  const statements: PlannedStatement[] = [
    ...plan.nullify.map((n) => ({ id: n.model, model: rows.model(n.model), columns: [n.edge.column] })),
    ...plan.steps.filter((s) => s.action === 'delete').map((s) => ({ id: s.model, model: rows.model(s.model) })),
    ...blanked.map((m) => ({ id: m, model: rows.model(m), columns: blankedColumns(e, m) })),
  ];
  await historyCheck(statements);
}

/** The keys of the rows of `n.model` that reference rows the plan deletes. */
export async function nullifyKeys(rows: ModelRows, n: NullifyStep, steps: SubjectRows['steps']): Promise<unknown[]> {
  const deleted = steps.get(n.edge.to) ?? [];
  const toPk = rows.pk(n.edge.to);
  const values = n.edge.toColumn === toPk ? deleted : (await rows.where(n.edge.to, toPk, deleted, [n.edge.toColumn])).map((r) => valueOf(r, n.edge.toColumn));
  const pk = rows.pk(n.model);
  return distinct((await rows.where(n.model, n.edge.column, distinct(values), [pk])).map((r) => valueOf(r, pk)));
}

async function update(e: Erasure, model: string, keys: readonly unknown[], values: (key: unknown) => Record<string, unknown>, perRow: boolean): Promise<number> {
  const pk = e.rows.pk(model);
  let count = 0;
  for (const chunk of perRow ? keys.map((k) => [k]) : e.rows.chunks(keys)) {
    const { query } = createQuery(e.rows.model(model), UpdateQueryBuilder);
    count += (await query.update(values(chunk[0])).whereIn(pk, chunk)).RowsAffected;
  }
  return count;
}

function blank(e: Erasure, model: string, keys: readonly unknown[]): Promise<number> {
  const spec = e.registry.personal(e.rows.model(model));
  if (!spec) return Promise.resolve(0);
  // A unique erased value differs per row: one statement per row.
  const perRow = spec.columns.some((c) => c.erased.kind === 'unique');
  return update(e, model, keys, (key) => Object.fromEntries(spec.columns.map((c) => [c.column, e.registry.erasedValueOf(spec, c, e.rows.keyTextOf(model, key))])), perRow);
}

async function remove(e: Erasure, model: string, keys: readonly unknown[]): Promise<number> {
  let count = 0;
  for (const chunk of e.rows.chunks(keys)) {
    const { query } = createQuery(e.rows.model(model), DeleteQueryBuilder);
    count += (await query.whereIn(e.rows.pk(model), chunk)).RowsAffected;
  }
  return count;
}

/** Nullify first, then the steps in plan order, then the outward rows; only of the models in `only`, when given. */
async function writesOf(e: Erasure, found: SubjectRows, only: ReadonlySet<string> | undefined): Promise<Write[]> {
  const { rows, plan } = e;
  const kept = (model: string): boolean => only === undefined || only.has(model);
  const writes: Write[] = [];
  for (const n of plan.nullify.filter((x) => kept(x.model))) {
    const keys = await nullifyKeys(rows, n, found.steps);
    writes.push({ model: n.model, action: 'nullify', keys, run: () => update(e, n.model, keys, () => ({ [n.edge.column]: null }), false), check: () => checkNullified(e, n.model, n.edge.column, keys) });
  }
  for (const step of plan.steps.filter((x) => kept(x.model))) {
    const keys = found.steps.get(step.model) ?? [];
    if (step.action === 'blank') writes.push({ model: step.model, action: 'blank', keys, run: () => blank(e, step.model, keys), check: () => checkBlanked(e, step.model, keys) });
    if (step.action === 'delete') writes.push({ model: step.model, action: 'delete', keys, run: () => remove(e, step.model, keys), check: () => checkDeleted(e, step.model, keys) });
  }
  for (const [model, list] of [...found.outward].filter(([m]) => kept(m))) {
    const keys = list.map((r) => valueOf(r, rows.pk(model)));
    if (keys.length > 0) writes.push({ model, action: 'outward', keys, run: () => blank(e, model, keys), check: () => checkBlanked(e, model, keys) });
  }
  for (const [model, list] of [...found.shared].filter(([m]) => kept(m))) {
    if (list.length > 0) writes.push({ model, action: 'shared', keys: list.map((r) => valueOf(r, rows.pk(model))) });
  }
  return writes;
}

/**
 * Model pairs [first, then]: rows of `first` are reached only through rows `then` writes away, by deleting a row a path
 * enters or by nullifying a key a path walks.
 */
function reachedThroughDeletes(plan: ErasurePlan): [string, string][] {
  const deleted = new Set(plan.steps.filter((s) => s.action === 'delete').map((s) => s.model));
  const nullified = (edge: GraphEdge) => plan.nullify.some((n) => n.edge.from === edge.from && n.edge.column === edge.column && n.edge.to === edge.to);
  const cutters = (model: string): string[] =>
    (plan.steps.find((s) => s.model === model)?.paths ?? []).flat().flatMap((edge) => [...(deleted.has(edge.to) ? [edge.to] : []), ...(nullified(edge) ? [edge.from] : [])]);
  const pairs: [string, string][] = plan.nullify.map((n) => [n.model, n.edge.to]);
  for (const s of plan.steps) for (const c of new Set(cutters(s.model))) if (c !== s.model) pairs.push([s.model, c]);
  for (const o of plan.outward) for (const c of new Set([...(deleted.has(o.edge.from) ? [o.edge.from] : []), ...cutters(o.edge.from)])) pairs.push([o.model, c]);
  return pairs;
}

/**
 * One transaction per connection. A connection whose rows are reached through rows another connection deletes or
 * unlinks commits first: otherwise a failure between the two leaves rows a rerun cannot find. Only models this subject
 * writes rows of order connections: without rows of `first` nothing is lost, without rows of `then` no path is cut.
 * Among the rest, the order of their first write, with the subject's connection as late as it can go, so a failure
 * elsewhere leaves the subject row for a rerun.
 */
function byConnection(e: Erasure, writes: readonly Write[]): Map<OrmDriver, Write[]> {
  const groups = new Map<OrmDriver, Write[]>();
  for (const w of writes.filter((x) => x.run)) {
    const driver = e.rows.driver(w.model);
    groups.set(driver, [...(groups.get(driver) ?? []), w]);
  }
  const keyed = new Set(writes.filter((w) => w.run && w.keys.length > 0).map((w) => w.model));
  const before = new Map<OrmDriver, Set<OrmDriver>>();
  for (const [first, then] of reachedThroughDeletes(e.plan)) {
    if (!keyed.has(first) || !keyed.has(then)) continue;
    const [a, b] = [e.rows.driver(first), e.rows.driver(then)];
    if (a !== b) before.set(b, (before.get(b) ?? new Set()).add(a));
  }
  const subject = e.rows.driver(e.plan.subject);
  const order: OrmDriver[] = [];
  const left = [...groups.keys()];
  while (left.length > 0) {
    const ready = left.filter((d) => [...(before.get(d) ?? [])].every((b) => order.includes(b)));
    if (ready.length === 0) {
      throw new PrivacyConfigError(`privacy: erasure of ${e.subject} deletes or nullifies rows on connections ${left.map((d) => d.Options.Name).join(', ')} through which each other's rows are reached; no order of their commits lets a rerun find them`);
    }
    const next = ready.find((d) => d !== subject) ?? ready[0];
    order.push(next);
    left.splice(left.indexOf(next), 1);
  }
  return new Map(order.map((d) => [d, groups.get(d) ?? []]));
}

/** A nested `transaction()` is a savepoint: the report and the listeners would claim writes the caller may still roll back. */
export function refuseCallerTransaction(drivers: Iterable<OrmDriver>): void {
  for (const driver of drivers) {
    if (driver.Transactions.Current !== undefined) {
      throw new PrivacyConfigError(`privacy: erase() commits on each connection and tells its listeners after the commits; call it outside the transaction open on connection ${driver.Options.Name}`);
    }
  }
}

function stepReport(e: Erasure, w: Write, rows: number, committed: boolean): ErasureStepReport {
  return { model: w.model, table: e.graph.models.get(w.model)?.table ?? w.model, action: w.action, rows, connection: e.graph.models.get(w.model)?.connection, committed, keys: w.keys.map((k) => e.rows.keyTextOf(w.model, k)) };
}

function withAudit(report: ErasureReport, audit: ErasureReport['audit']): ErasureReport {
  return audit ? { ...report, audit } : report;
}

/**
 * Collects every key inside the capture read scope and orders the writes by connection. `only`: the models whose rows
 * are written; the keys are collected for the whole plan, and the NOT NULL refusal runs again for them, now that a
 * statement inside the tenant has read the columns of its schema-mode models.
 */
export async function plannedWrites(e: Erasure, only?: ReadonlySet<string>): Promise<{ readonly writes: readonly Write[]; readonly groups: Map<OrmDriver, Write[]> }> {
  const writes = await captureReadScope().run(async () => writesOf(e, await subjectRows(e.rows, e.graph, e.plan, e.key), only));
  if (only) notNullRefusal(e, only);
  return { writes, groups: byConnection(e, writes) };
}

/** Collects every key inside the capture read scope, then writes as the caller, one transaction per connection. */
export async function erase(e: Erasure, options: EraseOptions = {}, only?: ReadonlySet<string>): Promise<ErasureReport> {
  // Before the dry-run return: the connection order refuses too.
  const { writes, groups } = await plannedWrites(e, only);
  if (options.dryRun === true) return { subject: e.subject, dryRun: true, scope: e.scope, steps: writes.map((w) => stepReport(e, w, w.keys.length, false)) };
  refuseCallerTransaction([...groups.keys(), ...(await listenerConnections())]);
  const written = new Map<Write, number>();
  let failure: { readonly connection: string; readonly error: unknown } | undefined;
  for (const [driver, group] of groups) {
    try {
      const counts = await driver.transaction(async () => {
        const out: number[] = [];
        for (const w of group) {
          out.push(w.run ? await w.run() : 0);
          if (w.check) await captureReadScope().run(w.check);
        }
        return out;
      });
      group.forEach((w, at) => written.set(w, counts.at(at) ?? 0));
    } catch (error) {
      failure = { connection: driver.Options.Name, error };
      break;
    }
  }

  const steps = writes.map((w) => stepReport(e, w, w.run ? (written.get(w) ?? 0) : w.keys.length, w.run !== undefined && written.has(w)));
  const report: ErasureReport = { subject: e.subject, dryRun: false, scope: e.scope, steps };

  // A tenant part never writes the global subject: only the global part may tell it erased.
  const reached = only === undefined;
  if (failure) {
    // The committed part is told first, so the history of rows already deleted is still forgotten; nothing, when nothing committed.
    const committed = steps.filter((s) => s.committed);
    const told: ListenersOutcome = committed.length > 0 ? await tellPrivacyListeners({ type: 'erased', subject: e.subject, report: { ...report, steps: committed }, subjectErased: reached && subjectErased(e.registry, report) }, e.log) : { failures: [] };
    const reason = failure.error instanceof Error ? failure.error.message : String(failure.error);
    throw new ErasureFailed(`privacy: erasure of ${e.subject} failed on connection ${failure.connection} (${reason}); ${committed.length} steps committed, rerun it`, withAudit(report, told.audit), told.failures, { cause: failure.error });
  }
  return tellErased(e, report, reached);
}

/**
 * Tells `erased` (awaited) with the committed steps only: a `shared` step holds keys of other people's rows. A required
 * listener's failure becomes ErasureFailed with the whole report.
 */
export async function tellErased(e: Pick<Erasure, 'subject' | 'log'>, report: ErasureReport, reached = true): Promise<ErasureReport> {
  const outcome = await tellPrivacyListeners({ type: 'erased', subject: e.subject, report: { ...report, steps: report.steps.filter((s) => s.committed) }, subjectErased: reached }, e.log);
  const out = withAudit(report, outcome.audit);
  if (outcome.failures.length > 0) {
    throw new ErasureFailed(`privacy: ${e.subject} is erased, but ${outcome.failures.map((f) => f.listener).join(', ')} failed; replay the report with forgetAudit(err.report)`, out, outcome.failures);
  }
  return out;
}
