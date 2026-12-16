import { DI } from '@spinajs/di';

import type { RelationGraph } from './graph.js';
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
}

/** Candidate rows of an outward step that only rows of this subject reference: a row referenced from outside is shared. */
async function unsharedRows(rows: ModelRows, graph: RelationGraph, o: OutwardStep, steps: ReadonlyMap<string, readonly unknown[]>): Promise<Row[]> {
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
  return candidates.filter((c) => !shared.has(keyText(valueOf(c, pk))));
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
  for (const o of plan.outward) {
    const pk = rows.pk(o.model);
    const known = outward.get(o.model) ?? [];
    const seen = new Set(known.map((r) => keyText(valueOf(r, pk))));
    outward.set(o.model, [...known, ...(await unsharedRows(rows, graph, o, steps)).filter((r) => !seen.has(keyText(valueOf(r, pk))))]);
  }
  return { steps, outward };
}

/** Columns an export leaves out of a model's rows: `@Hidden` ones, and personal columns of category `credential`. */
function omitted(rows: ModelRows, registry: PersonalDataRegistry, id: string): ReadonlySet<string> {
  const credential = registry.personalModels().find((p) => p.id === id)?.columns.filter((c) => c.category === 'credential') ?? [];
  return new Set([...(rows.descriptor(id).Hidden ?? []), ...credential.map((c) => c.column)]);
}

const without = (row: Row, columns: ReadonlySet<string>): Row => Object.fromEntries(Object.entries(row).filter(([column]) => !columns.has(column)));

/** Whole rows of every step and the unshared outward rows; run it inside `captureReadScope().run()`. */
export async function exportedRows(rows: ModelRows, registry: PersonalDataRegistry, plan: ErasurePlan, found: SubjectRows): Promise<Record<string, Row[]>> {
  const models = new Map<string, Row[]>();
  for (const step of plan.steps) models.set(step.model, await rows.where(step.model, rows.pk(step.model), found.steps.get(step.model) ?? []));
  for (const [model, outward] of found.outward) models.set(model, [...outward]);
  return Object.fromEntries([...models].map(([model, list]) => [model, list.map((row) => rows.readable(model, without(row, omitted(rows, registry, model))))]));
}

export async function contributions(subject: string): Promise<Record<string, unknown>> {
  const contributors = (await DI.resolve(Array.ofType(SubjectExportContributor))) ?? [];
  const parts: [string, unknown][] = [];
  for (const c of contributors) parts.push([c.name, await c.contribute(subject)]);
  return Object.fromEntries(parts);
}
