import { DI } from '@spinajs/di';

import type { RelationGraph } from './graph.js';
import type { TenantNotVisited } from './listener.js';
import type { ErasurePlan, OutwardStep } from './plan.js';
import type { PersonalDataRegistry } from './registry.js';
import { distinct, keyText, valueOf } from './rows.js';
import type { ModelRows, Row } from './rows.js';

export interface SubjectRef {
  readonly type: string;
  readonly id: string | number;
}

export interface SubjectExport {
  /** `'users:42'` */
  readonly subject: string;
  /** ISO time */
  readonly generatedAt: string;
  /** Rows by model id: whole rows minus credential and `@Hidden` columns. */
  readonly models: Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>>;
  /** Added by SubjectExportContributors. */
  readonly extra: Readonly<Record<string, unknown>>;
  /** The per-tenant route: each visited tenant's rows by model id; `models` then holds the global rows. */
  readonly tenants?: Readonly<Record<string, Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>>>>;
  /** The per-tenant route: the tenants not visited, and so not in the answer, with their state. */
  readonly notVisited?: readonly TenantNotVisited[];
}

/** Adds a named part to every export. */
export abstract class SubjectExportContributor {
  public abstract readonly name: string;
  public abstract contribute(subject: string): Promise<unknown>;
}

export interface SubjectRows {
  /** The keys of every step's rows, by model. */
  readonly steps: ReadonlyMap<string, readonly unknown[]>;
  /** The rows of outward models that no row outside these key sets references (rule 9), by model. */
  readonly outward: ReadonlyMap<string, readonly Row[]>;
  /** The rows of outward models that a row outside them references too: left as they are. */
  readonly shared: ReadonlyMap<string, readonly Row[]>;
}

/** The rows an outward step reaches, split by whether a row outside this subject's key sets references them too. */
async function outwardRows(rows: ModelRows, graph: RelationGraph, o: OutwardStep, steps: ReadonlyMap<string, readonly unknown[]>): Promise<{ readonly own: Row[]; readonly shared: Row[] }> {
  const refs = (await rows.where(o.edge.from, rows.pk(o.edge.from), steps.get(o.edge.from) ?? [], [o.edge.column])).map((r) => valueOf(r, o.edge.column));
  const candidates = await rows.where(o.model, o.edge.toColumn, distinct(refs));
  const pk = rows.pk(o.model);
  const shared = new Set<string>();
  for (const e of graph.edges.filter((x) => x.to === o.model)) {
    const values = distinct(candidates.map((c) => valueOf(c, e.toColumn)));
    const keys = steps.get(e.from);
    // Every row of a model outside the plan is outside it; only a step's rows need their keys, so only steps need a pk.
    const fromPk = keys ? rows.pk(e.from) : undefined;
    const own = new Set((keys ?? []).map(keyText));
    const referencing = await rows.where(e.from, e.column, values, fromPk ? [fromPk, e.column] : [e.column]);
    const outside = new Set(referencing.filter((r) => !fromPk || !own.has(keyText(valueOf(r, fromPk)))).map((r) => keyText(valueOf(r, e.column))));
    for (const c of candidates) if (outside.has(keyText(valueOf(c, e.toColumn)))) shared.add(keyText(valueOf(c, pk)));
  }
  const isShared = (c: Row): boolean => shared.has(keyText(valueOf(c, pk)));
  return { own: candidates.filter((c) => !isShared(c)), shared: candidates.filter(isShared) };
}

/** The rows of one subject the plan reaches: run it inside `captureReadScope().run()`. */
export async function subjectRows(rows: ModelRows, graph: RelationGraph, plan: ErasurePlan, key: unknown): Promise<SubjectRows> {
  const subjectPk = rows.pk(plan.subject);
  // The caller names the subject by its model value (a `@Uuid()` key as text); rows are compared by their stored keys.
  const [stored] = await rows.where(plan.subject, subjectPk, [key], [subjectPk]);
  const raw = stored ? valueOf(stored, subjectPk) : key;
  const steps = new Map<string, unknown[]>();
  for (const step of plan.steps) steps.set(step.model, await rows.keysAlong(step, subjectPk, raw));
  const outward = new Map<string, Row[]>();
  const shared = new Map<string, Row[]>();
  const add = (into: Map<string, Row[]>, model: string, found: readonly Row[]): void => {
    const pk = rows.pk(model);
    const known = into.get(model) ?? [];
    const seen = new Set(known.map((r) => keyText(valueOf(r, pk))));
    into.set(model, [...known, ...found.filter((r) => !seen.has(keyText(valueOf(r, pk))))]);
  };
  for (const o of plan.outward) {
    const found = await outwardRows(rows, graph, o, steps);
    add(outward, o.model, found.own);
    add(shared, o.model, found.shared);
  }
  return { steps, outward, shared };
}

/** Columns an export leaves out of a model's rows: `@Hidden` ones, and personal columns of category `credential`. */
function omitted(rows: ModelRows, registry: PersonalDataRegistry, id: string): ReadonlySet<string> {
  const credential = registry.personalModels().find((p) => p.id === id)?.columns.filter((c) => c.category === 'credential') ?? [];
  return new Set([...(rows.descriptor(id).Hidden ?? []), ...credential.map((c) => c.column)]);
}

const without = (row: Row, columns: ReadonlySet<string>): Row => Object.fromEntries(Object.entries(row).filter(([column]) => !columns.has(column)));

/** Whole rows of every step and the unshared outward rows, only of the models in `only` when given; run it inside `captureReadScope().run()`. */
export async function exportedRows(rows: ModelRows, registry: PersonalDataRegistry, plan: ErasurePlan, found: SubjectRows, only?: ReadonlySet<string>): Promise<Record<string, Row[]>> {
  const kept = (model: string): boolean => only === undefined || only.has(model);
  const models = new Map<string, Row[]>();
  for (const step of plan.steps.filter((x) => kept(x.model))) models.set(step.model, await rows.where(step.model, rows.pk(step.model), found.steps.get(step.model) ?? []));
  for (const [model, outward] of [...found.outward].filter(([m]) => kept(m))) models.set(model, [...outward]);
  return Object.fromEntries([...models].map(([model, list]) => [model, list.map((row) => rows.readable(model, without(row, omitted(rows, registry, model))))]));
}

export async function contributions(subject: string): Promise<Record<string, unknown>> {
  const contributors = (await DI.resolve(Array.ofType(SubjectExportContributor))) ?? [];
  const parts: [string, unknown][] = [];
  for (const c of contributors) parts.push([c.name, await c.contribute(subject)]);
  return Object.fromEntries(parts);
}
