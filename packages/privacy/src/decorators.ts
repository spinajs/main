import { ModelBase } from '@spinajs/orm';
import type { ModelBaseClass } from '@spinajs/orm';

import { PrivacyConfigError } from './errors.js';

const PERSONAL_DATA_CATEGORIES = ['identity', 'contact', 'address', 'financial', 'health', 'location', 'behaviour', 'credential', 'other'] as const;
export type PersonalDataCategory = (typeof PERSONAL_DATA_CATEGORIES)[number];

export interface PersonalDataOptions {
  readonly category: PersonalDataCategory;
  /** What erasure writes; default null (the column must be nullable without it). The string 'unique' writes `erased:<table>:<pk>`. */
  readonly erasedValue?: string | number | boolean | null;
  /** Duration such as '2y', '90d'; the column is blanked that long after retentionFrom. */
  readonly retention?: string;
  /** Default: the model's CreatedAt timestamp column (GV-Q11 B). */
  readonly retentionFrom?: string;
  /** Free text for the data map (purpose of processing). */
  readonly purpose?: string;
}

export interface PersonalModelOptions {
  readonly erase?: 'blank' | 'delete';
  readonly retention?: string;
  readonly retentionFrom?: string;
  readonly purpose?: string;
}

export interface DataSubjectOptions {
  /** The prefix of dataSubject strings; default the table name. */
  readonly type?: string;
}

// Decorators run when a class is defined, before any container exists, so the declarations are module state (as
// those of @History in @spinajs/orm-history are). Everything resolved from them lives on PersonalDataRegistry.
const columns = new Map<ModelBaseClass, Map<string, PersonalDataOptions>>();
const models = new Map<ModelBaseClass, PersonalModelOptions>();
const subjects = new Map<ModelBaseClass, DataSubjectOptions>();

function isModelClass(x: unknown): x is ModelBaseClass {
  return typeof x === 'function' && x.prototype instanceof ModelBase;
}

export function registerPersonalData(model: ModelBaseClass, column: string, options: PersonalDataOptions): void {
  if (!PERSONAL_DATA_CATEGORIES.includes(options.category)) {
    throw new PrivacyConfigError(`@PersonalData on ${model.name}.${column}: category ${String(options.category)} is not one of ${PERSONAL_DATA_CATEGORIES.join(', ')}`);
  }
  const declared = columns.get(model) ?? new Map<string, PersonalDataOptions>();
  columns.set(model, declared.set(column, options));
}

export function registerDataSubject(model: ModelBaseClass, options: DataSubjectOptions = {}): void {
  if (options.type !== undefined && (options.type.trim() === '' || options.type.includes(':'))) {
    throw new PrivacyConfigError(`@DataSubject on ${model.name}: type '${options.type}' must be non-empty and hold no ':', which separates type and id in a dataSubject string`);
  }
  subjects.set(model, options);
}

/** Marks a column as personal data. */
export function PersonalData(options: PersonalDataOptions): (target: object, property: string | symbol) => void {
  return (target, property): void => {
    const model: unknown = target.constructor;
    if (!isModelClass(model)) throw new PrivacyConfigError(`@PersonalData on ${String(property)}: only a column of a model class can be personal data`);
    registerPersonalData(model, String(property), options);
  };
}

/** Options for the whole model: how erasure treats its rows, and retention of whole rows. */
PersonalData.Model = (options: PersonalModelOptions): ((target: ModelBaseClass) => void) => {
  return (target): void => {
    models.set(target, options);
  };
};

/** Marks the model whose rows are people (the root of every cascade plan). */
export function DataSubject(options: DataSubjectOptions = {}): (target: ModelBaseClass) => void {
  return (target): void => registerDataSubject(target, options);
}

/** `model` and its base classes, nearest first. */
function lineageOf(model: ModelBaseClass): ModelBaseClass[] {
  const lineage: ModelBaseClass[] = [];
  for (let c: unknown = model; isModelClass(c); c = Object.getPrototypeOf(c)) lineage.push(c);
  return lineage;
}

/** The personal columns of `model`, its base classes' included; a column declared again in a subclass takes its options there. */
export function declaredColumns(model: ModelBaseClass): ReadonlyMap<string, PersonalDataOptions> {
  const merged = new Map<string, PersonalDataOptions>();
  for (const c of lineageOf(model).reverse()) for (const [column, options] of columns.get(c) ?? []) merged.set(column, options);
  return merged;
}

/** The model options of `model` or of its nearest base class that has them. */
export function declaredModel(model: ModelBaseClass): PersonalModelOptions | undefined {
  return lineageOf(model)
    .map((c) => models.get(c))
    .find((o) => o !== undefined);
}

/** A data subject is the marked class itself: a subclass on the same table would be a second subject of that type. */
export function declaredSubject(model: ModelBaseClass): DataSubjectOptions | undefined {
  return subjects.get(model);
}
