import { registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { Bootstrapper, Injectable } from '@spinajs/di';
import type { ModelBaseClass } from '@spinajs/orm';

export const DEFAULT_HISTORY_TRAIL = 'history';

// The pattern @spinajs/audit accepts for a key of audit.trails.
const TRAIL_NAME = '^[A-Za-z][A-Za-z0-9_-]{0,63}$';

// The section and a rule are closed with propertyNames, not additionalProperties, as in @spinajs/audit: the
// configuration's removeAdditional would drop a misspelt key silently. Each enum is derived from the properties it
// closes, so the two cannot drift.
const RULE = {
  models: { anyOf: [{ const: '*' }, { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } }] },
  trail: { type: 'string', pattern: TRAIL_NAME },
};

const SECTION = {
  rules: { type: 'array', items: { type: 'object', required: ['models'], propertyNames: { enum: Object.keys(RULE) }, properties: RULE }, default: [] },
  // What a tracked insert does when the keys it wrote are not reported or have no text.
  onUnknownKeys: { type: 'string', enum: ['warn', 'throw'], default: 'warn' },
};

// The audit root is open: each section under it is validated by the package that reads it.
export const AUDIT_DATA_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/orm-history.audit-data.configuration.schema.json',
  $configurationModule: 'audit.data',
  description: 'Row history of ORM models (audit.data.*)',
  type: 'object',
  propertyNames: { enum: Object.keys(SECTION) },
  properties: SECTION,
};

registerConfigurationSchemaAtImport(AUDIT_DATA_CONFIGURATION_SCHEMA);

// DI.clearCache() drops the import-time registration, and a module's top level runs once per process.
@Injectable(Bootstrapper)
export class AuditDataConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(AUDIT_DATA_CONFIGURATION_SCHEMA);
  }
}

/** One entry of `audit.data.rules`, in the shape the schema above accepts. */
export interface DataRule {
  readonly models: '*' | readonly string[];
  /** Default `history`. */
  readonly trail?: string;
}

/** `model` and its base classes, nearest first. */
export function* lineageOf(model: ModelBaseClass): Generator<ModelBaseClass> {
  for (let c: unknown = model; typeof c === 'function' && c !== Function.prototype; c = Object.getPrototypeOf(c)) yield c as ModelBaseClass;
}

/** The first rule that names the model or one of its base classes, or matches everything. */
export function ruleFor(model: ModelBaseClass, rules: readonly DataRule[]): DataRule | undefined {
  if (rules.length === 0) return undefined;
  const names = [...lineageOf(model)].map((c) => c.name);
  return rules.find((r) => r.models === '*' || r.models.some((n) => names.includes(n)));
}
