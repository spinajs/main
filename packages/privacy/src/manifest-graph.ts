import { InvalidArgument } from '@spinajs/exceptions';
import { dataMap } from '@spinajs/manifest';
import type { Manifest, ModelEntry, ModelRelation } from '@spinajs/manifest';

import { PrivacyConfigError } from './errors.js';
import { uniqueEdges } from './graph.js';
import type { GraphEdge, GraphModel, RelationGraph } from './graph.js';
import { cascadePlan } from './plan.js';
import type { ErasurePlan, PersonalModels } from './plan.js';

/** Models by class name: relations name their targets by class, and the ORM graph names its models by class. */
function byClass(manifest: Manifest): ReadonlyMap<string, ModelEntry> {
  const models = new Map<string, ModelEntry>();
  for (const m of manifest.models) {
    const known = models.get(m.className);
    if (known) throw new InvalidArgument(`graphFromManifest: the models ${known.id} and ${m.id} are both named ${m.className}; a relation target names a model by class`);
    models.set(m.className, m);
  }
  return models;
}

function pkOf(m: ModelEntry): string {
  const keys = m.columns.filter((c) => c.primary);
  return keys.length === 1 ? keys[0].name : '';
}

function nodeOf(m: ModelEntry): GraphModel {
  return { id: m.className, table: m.tableName, pk: pkOf(m), connection: m.connection };
}

/** The manifest records a column's TypeScript type, not its table: nullability stays unknown, as before the ORM reads table info. */
function edge(from: string, column: string, to: string, toColumn: string, via?: string): GraphEdge {
  return { from, column, to, toColumn, nullable: undefined, ...(via === undefined ? {} : { via }) };
}

function edgesOf(owner: ModelEntry, r: ModelRelation, models: ReadonlyMap<string, ModelEntry>): GraphEdge[] {
  const at = `relation ${owner.className}.${r.name}`;
  const find = (name: string, what: string): ModelEntry => {
    const m = models.get(name);
    if (!m) throw new InvalidArgument(`graphFromManifest: the ${what} of ${at}, ${name}, is no model of the manifest`);
    return m;
  };
  const target = find(r.target, 'target');
  const foreignKey = (fallback?: string): string => {
    const key = r.foreignKey ?? fallback;
    if (key === undefined) throw new InvalidArgument(`graphFromManifest: ${at} has no foreign key; rebuild the manifest with spinajs build`);
    return key;
  };
  if (r.kind === 'belongsTo' || r.kind === 'forwardBelongsTo') return [edge(owner.className, foreignKey(), target.className, r.primaryKey ?? pkOf(target))];
  if (r.kind === 'hasMany') return [edge(target.className, foreignKey(), owner.className, r.primaryKey ?? pkOf(owner))];
  if (!r.junction) throw new InvalidArgument(`graphFromManifest: ${at} has no junction; rebuild the manifest with spinajs build`);
  const junction = find(r.junction.model, 'junction');
  return [edge(junction.className, r.junction.sourceKey, owner.className, r.primaryKey ?? pkOf(owner), junction.className), edge(junction.className, r.junction.targetKey, target.className, foreignKey(pkOf(target)), junction.className)];
}

/** The relation graph of every model of `manifest`, as `graphFromOrm` reads it at run time, without nullability. */
export function graphFromManifest(manifest: Manifest): RelationGraph {
  const models = byClass(manifest);
  return {
    models: new Map([...models.values()].map((m) => [m.className, nodeOf(m)])),
    edges: uniqueEdges([...models.values()].flatMap((m) => m.relations.flatMap((r) => edgesOf(m, r, models)))),
  };
}

/** The personal models and the data subjects (by type) of the manifest's `personalData` section, named by class. */
export function personalModelsFromManifest(manifest: Manifest): PersonalModels & { readonly types: ReadonlyMap<string, string> } {
  const map = dataMap(manifest);
  const ids = new Map(manifest.models.map((m) => [m.id, m.className]));
  const classOf = (id: string): string => {
    const name = ids.get(id);
    if (name === undefined) throw new PrivacyConfigError(`privacy: the personal data of ${id} names no model of the manifest`);
    return name;
  };
  return {
    subjects: new Set(map.subjects.map((s) => classOf(s.model))),
    personal: new Map(map.models.map((m) => [classOf(m.model), { erase: m.erase, columns: m.columns.map((c) => c.column) }])),
    types: new Map(map.subjects.map((s) => [s.type, classOf(s.model)])),
  };
}

/** The cascade plan of a subject type from the manifest alone; every key into a `delete` step is of unknown nullability. */
export function planFromManifest(manifest: Manifest, subjectType: string): ErasurePlan {
  const personal = personalModelsFromManifest(manifest);
  const subject = personal.types.get(subjectType);
  if (subject === undefined) throw new PrivacyConfigError(`no @DataSubject model of the manifest has the type ${subjectType}; known: ${[...personal.types.keys()].join(', ') || 'none'}`);
  return cascadePlan(graphFromManifest(manifest), subject, personal);
}
