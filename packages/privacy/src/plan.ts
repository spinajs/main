import { InvalidArgument } from '@spinajs/exceptions';
import { compareStrings } from '@spinajs/util';

import type { GraphEdge, RelationGraph } from './graph.js';

export type StepAction = 'blank' | 'delete' | 'keep';

export interface PlanStep {
  readonly model: string;
  readonly table: string;
  /** Every path from the subject's table to this table, each nearest edge first; keys are the union over paths. `[[]]` for the subject itself. */
  readonly paths: readonly (readonly GraphEdge[])[];
  readonly action: StepAction;
  readonly columns: readonly string[];
  /** The keys an owned model (rule 2) was entered through, set when it also has keys into other steps of this plan: those were not followed. */
  readonly onlyThrough?: readonly string[];
}

export interface ErasurePlan {
  readonly subject: string;
  /** Referencing tables before the tables they reference (rule 6). */
  readonly steps: readonly PlanStep[];
  /** Personal models that no plan of any subject type reaches. */
  readonly unreachable: readonly string[];
  /** Personal models owned by or reached from another subject model; informational, erase does not refuse on them. */
  readonly otherSubjects: readonly string[];
  readonly outward: readonly OutwardStep[];
  /** Run before the `delete` steps they point at. */
  readonly nullify: readonly NullifyStep[];
  /** erase refuses while this is non-empty. */
  readonly blocked: readonly BlockedStep[];
}

export interface OutwardStep {
  readonly model: string;
  readonly table: string;
  /** The key from the subject or a step to this model, one hop out. */
  readonly edge: GraphEdge;
  readonly columns: readonly string[];
}

/** Rows of `model` whose `edge.column` holds a key a `delete` step removes get NULL there first, whoever they belong to. */
export interface NullifyStep {
  readonly model: string;
  readonly table: string;
  readonly edge: GraphEdge;
}

export interface BlockedStep {
  readonly model: string;
  readonly edge?: GraphEdge;
  readonly reason: 'references-deleted-rows' | 'unknown-nullability' | 'delete-in-cycle';
}

export interface PersonalModels {
  readonly personal: ReadonlyMap<string, { readonly erase: 'blank' | 'delete'; readonly columns: readonly string[] }>;
  readonly subjects: ReadonlySet<string>;
}

type Paths = Map<string, GraphEdge[][]>;

/** Rules 1-5: every path from `subject` to each model it reaches. */
function reach(edges: readonly GraphEdge[], subject: string, subjects: ReadonlySet<string>, owned: ReadonlySet<string>): Paths {
  const paths: Paths = new Map([[subject, [[]]]]);
  const add = (model: string, path: GraphEdge[]): void => {
    paths.set(model, [...(paths.get(model) ?? []), path]);
  };
  const walk = (model: string, path: GraphEdge[], onPath: ReadonlySet<string>): void => {
    for (const e of edges) {
      // Rule 3: no edge enters a subject model; rule 2: an owned model is entered only through its own key.
      if (e.to !== model || subjects.has(e.from) || owned.has(e.from)) continue;
      const next = [...path, e];
      add(e.from, next);
      if (!onPath.has(e.from)) walk(e.from, next, new Set([...onPath, e.from]));
    }
  };
  for (const e of edges) {
    if (e.to !== subject || subjects.has(e.from)) continue;
    add(e.from, [e]);
    walk(e.from, [e], new Set([e.from]));
  }
  return paths;
}

/** Strongly connected parts of the steps over their keys (Tarjan), referencing parts first. */
function parts(edges: readonly GraphEdge[], ids: readonly string[]): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const found: string[][] = [];
  const visit = (v: string): void => {
    index.set(v, index.size);
    low.set(v, index.get(v)!);
    stack.push(v);
    for (const e of edges) {
      if (e.from !== v || !ids.includes(e.to)) continue;
      if (!index.has(e.to)) visit(e.to);
      if (stack.includes(e.to)) low.set(v, Math.min(low.get(v)!, low.get(e.to)!));
    }
    if (low.get(v) !== index.get(v)) return;
    const part = stack.splice(stack.indexOf(v));
    found.push(part);
  };
  for (const id of ids) if (!index.has(id)) visit(id);
  // Tarjan finishes a part after every part it references.
  return found.reverse();
}

function tableOf(graph: RelationGraph, model: string): string {
  const node = graph.models.get(model);
  if (!node) throw new InvalidArgument(`cascadePlan: ${model} is in an edge but not in the relation graph`);
  return node.table;
}

const actionOf = (models: PersonalModels, model: string): StepAction => models.personal.get(model)?.erase ?? 'keep';

/** Rule 9: keys from the subject row or a blank/delete step one hop out to a personal model no subject owns and no step is. */
function outwardEdges(edges: readonly GraphEdge[], subject: string, steps: Paths, models: PersonalModels, owned: ReadonlySet<string>): GraphEdge[] {
  return edges.filter((e) => steps.has(e.from) && (e.from === subject || actionOf(models, e.from) !== 'keep') && models.personal.has(e.to) && !models.subjects.has(e.to) && !owned.has(e.to) && !steps.has(e.to));
}

/** Rules 10 and 11: every key into rows a `delete` step removes, and the deletes no order can run. */
function deleteChecks(graph: RelationGraph, edges: readonly GraphEdge[], steps: readonly PlanStep[], cyclic: ReadonlySet<string>): Pick<ErasurePlan, 'nullify' | 'blocked'> {
  const earlier = new Set<string>();
  const nullify: NullifyStep[] = [];
  const blocked: BlockedStep[] = [];
  for (const d of steps.filter((s) => s.action === 'delete')) {
    if (cyclic.has(d.model)) blocked.push({ model: d.model, reason: 'delete-in-cycle' });
    for (const e of edges.filter((x) => x.to === d.model)) {
      // Only an earlier delete entered through this key removes every row that holds it.
      if (earlier.has(e.from) && steps.some((s) => s.model === e.from && s.paths.some((p) => p.at(-1) === e))) continue;
      if (e.nullable === true) nullify.push({ model: e.from, table: tableOf(graph, e.from), edge: e });
      else blocked.push({ model: e.from, edge: e, reason: e.nullable === false ? 'references-deleted-rows' : 'unknown-nullability' });
    }
    earlier.add(d.model);
  }
  return { nullify, blocked };
}

function stepOf(graph: RelationGraph, model: string, paths: GraphEdge[][], models: PersonalModels, onlyThrough: readonly string[] | undefined): PlanStep {
  const personal = models.personal.get(model);
  return {
    model,
    table: tableOf(graph, model),
    paths,
    action: actionOf(models, model),
    columns: personal?.columns ?? [],
    ...(onlyThrough === undefined ? {} : { onlyThrough }),
  };
}

function onlyThroughOf(edges: readonly GraphEdge[], model: string, subject: string, reached: Paths): string[] | undefined {
  const others = edges.some((e) => e.from === model && e.to !== subject && reached.has(e.to));
  if (!others) return undefined;
  return [...new Set(edges.filter((e) => e.from === model && e.to === subject).map((e) => e.column))].sort();
}

const longest = (paths: readonly (readonly GraphEdge[])[]): number => Math.max(...paths.map((p) => p.length));

/** The erasure order of one subject model's rows and of every row that belongs to them, from the relation graph alone. */
export function cascadePlan(graph: RelationGraph, subjectModel: string, models: PersonalModels): ErasurePlan {
  if (!models.subjects.has(subjectModel)) throw new InvalidArgument(`cascadePlan: ${subjectModel} is no @DataSubject model`);
  const edges = [...graph.edges].sort((a, b) => compareStrings(`${a.from}.${a.column}>${a.to}`, `${b.from}.${b.column}>${b.to}`));
  const owned = new Set(edges.filter((e) => models.subjects.has(e.to) && !models.subjects.has(e.from)).map((e) => e.from));
  const reached = new Map([...models.subjects].map((s) => [s, reach(edges, s, models.subjects, owned)]));
  const own = reached.get(subjectModel)!;

  const ordered = parts(edges, [...own.keys()].sort());
  const cyclic = new Set(ordered.filter((p) => p.length > 1 || edges.some((e) => e.from === p[0] && e.to === p[0])).flat());
  const steps = ordered.flatMap((part) => part.sort((a, b) => longest(own.get(b)!) - longest(own.get(a)!) || compareStrings(a, b)).map((m) => stepOf(graph, m, own.get(m)!, models, m === subjectModel || !owned.has(m) ? undefined : onlyThroughOf(edges, m, subjectModel, own))));

  const outward = outwardEdges(edges, subjectModel, own, models, owned);
  const covered = new Map([...reached].map(([s, paths]) => [s, new Set([...paths.keys(), ...outwardEdges(edges, s, paths, models, owned).map((e) => e.to)])]));
  const personal = [...models.personal.keys()].sort();
  const elsewhere = (m: string): boolean => [...covered].some(([s, set]) => s !== subjectModel && set.has(m));
  return {
    subject: subjectModel,
    steps,
    unreachable: personal.filter((m) => ![...covered.values()].some((set) => set.has(m))),
    otherSubjects: personal.filter((m) => !models.subjects.has(m) && !covered.get(subjectModel)!.has(m) && elsewhere(m)),
    outward: outward.map((edge) => ({ model: edge.to, table: tableOf(graph, edge.to), edge, columns: models.personal.get(edge.to)?.columns ?? [] })),
    ...deleteChecks(graph, edges, steps, cyclic),
  };
}
