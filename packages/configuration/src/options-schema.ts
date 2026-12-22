import type { ErrorObject, SchemaObject } from 'ajv';
import _ from 'lodash';
import { ConfigVar } from '@spinajs/configuration-common';
import type { Class } from '@spinajs/di';
import { InternalLogger } from '@spinajs/internal-logger';

import { declaredKeysAt, nearestKey } from './dropped-keys.js';
import { InvalidConfiguration } from './exception.js';
import { findNonFinite } from './non-finite.js';
import { OPTIONS_CHECK } from './options-check.js';
import { createValidator } from './validator.js';
import { nonFiniteError, segmentsOf, toViolations } from './violations.js';

const OPTIONS_SCHEMA = Symbol.for('spinajs:options-schema');

// What the entry itself holds, whatever class it picks.
const ENTRY_KEYS = ['service', 'name'];

const UNKNOWN_KEY_MESSAGE = 'Option ${path} is not declared by the options schema of ${service} and is passed on unchecked${?suggestion}; did you mean ${suggestion}?${/suggestion}';

// Own instances for each schema: one Ajv refuses a second schema of the same $id, which two copies of a package bring.
const VALIDATORS = new WeakMap<SchemaObject, ReturnType<typeof createValidators>>();

const createValidators = () => ({
  exact: createValidator({ removeAdditional: false, coerceTypes: false }),
  coercing: createValidator({ removeAdditional: false }),
});

function validatorsOf(schema: SchemaObject) {
  const validators = VALIDATORS.get(schema) ?? createValidators();
  VALIDATORS.set(schema, validators);
  return validators;
}

// By class and place, not by entry object: a reload, and each read of a branched path, gives new objects.
const REPORTED = new WeakMap<Class<unknown>, Set<string>>();

/**
 * Declares the options a class picked by name in the configuration takes, as a JSON schema. {@link checkOptions} checks
 * them against it; `@AutoinjectService` does so for every entry before it creates the instance.
 *
 * A subclass inherits the schema of its base and adds its own keys with a schema of its own.
 *
 * @example
 * ```ts
 * @OptionsSchema({
 *   type: 'object',
 *   required: ['host'],
 *   properties: { host: { type: 'string' }, port: { type: 'integer', default: 21 } },
 * })
 * class FtpStore extends Store {}
 * ```
 */
export function OptionsSchema(schema: SchemaObject) {
  return (target: Class<unknown>): void => {
    Reflect.defineMetadata(OPTIONS_SCHEMA, schema, target);
    Reflect.defineMetadata(OPTIONS_CHECK, checkOptions, target);
  };
}

/**
 * A copy of `options` with the defaults and the coercion of every options schema in the class chain of `type`; the same
 * object when the chain has none. `options` itself is never changed. A key no schema declares is logged and kept.
 *
 * @param path - configuration path of the entry, for messages, eg. `queue.connections.0`
 * @throws InvalidConfiguration naming the path, the entry, the class and each bad key, never a value
 */
export function checkOptions<T extends object>(type: Class<unknown>, options: T, path?: string): T {
  const schemas = schemasOf(type);
  if (schemas.length === 0) return options;

  const at = path ?? type.name;
  const checked = copyOf(options);

  // Subclass first, so that its defaults win. Without coercion: coerceTypes would accept null as 0, false or ''.
  const nulls = schemas.toReversed().flatMap(({ name, schema }) => {
    const { exact } = validatorsOf(schema);
    exact.validate(schema, checked);
    return toViolations(at, name, (exact.errors ?? []).filter((e) => isNullOfOtherType(checked, e)));
  });
  // A null refused above is 0, false or '' from here on: what else its key breaks says nothing about the entry.
  const nullPaths = new Set(nulls.map((v) => v.path));
  const refused = schemas
    .flatMap(({ name, schema }) => {
      const { coercing } = validatorsOf(schema);
      return coercing.validate(schema, checked) ? [] : toViolations(at, name, coercing.errors ?? []);
    })
    .filter((v) => !nullPaths.has(v.path));
  // Ajv coerces '1e999' to Infinity. A number that was given as one is not the coercion's.
  const nonFinite = findNonFinite(checked, true).filter((p) => typeof _.get(options, segmentsOf(p)) !== 'number');

  const violations = _.uniqBy([...nulls, ...refused, ...toViolations(at, type.name, nonFinite.map(nonFiniteError))], (v) => `${v.path} ${v.message}`);
  const entry: unknown = Reflect.get(checked, 'name');
  if (violations.length !== 0) {
    const place = `${typeof entry === 'string' ? `entry ${entry}, ` : ''}class ${type.name}`;
    // Without the raw Ajv errors: the params of a $data rule hold the value of another key.
    throw new InvalidConfiguration(`Invalid configuration: ${violations.map((v) => `${v.path} ${v.message}`).join('; ')} ( ${place} )`, undefined, violations);
  }

  reportUnknown(type, schemas, checked, at, entry);
  return checked;
}

// Base class first.
function schemasOf(type: Class<unknown>): { name: string; schema: SchemaObject }[] {
  const found: { name: string; schema: SchemaObject }[] = [];
  for (let c: unknown = type; typeof c === 'function'; c = Object.getPrototypeOf(c)) {
    const schema = Reflect.getOwnMetadata(OPTIONS_SCHEMA, c) as SchemaObject | undefined;
    if (schema !== undefined) found.unshift({ name: schema.$id ?? c.name, schema });
  }
  return found;
}

const isNullOfOtherType = (checked: object, e: ErrorObject): boolean => e.keyword === 'type' && _.get(checked, segmentsOf(e.instancePath)) === null;

// Plain objects and arrays are copied and lazy values read; a class instance, a function or a buffer stays as it is.
const copyNested = (value: unknown): unknown => {
  // null, because lodash takes undefined for "not handled" and would copy the ConfigVar.
  if (value instanceof ConfigVar) return (_.cloneDeepWith(value.get(), copyNested) as unknown) ?? null;
  return Array.isArray(value) || _.isPlainObject(value) ? undefined : value;
};

const copyOf = <T extends object>(options: T): T => _.cloneDeepWith(options, (v: unknown) => (v === options ? undefined : copyNested(v))) as T;

function reportUnknown(type: Class<unknown>, schemas: { schema: SchemaObject }[], checked: object, at: string, entry: unknown): void {
  const declared = [...ENTRY_KEYS, ...schemas.flatMap(({ schema }) => declaredKeysAt(schema, []))];
  const reported = REPORTED.get(type) ?? new Set<string>();
  REPORTED.set(type, reported);

  for (const key of _.difference(Object.keys(checked), declared)) {
    // A factory may check the entry a second time and not know its path, so the path counts for a nameless entry only.
    const seen = JSON.stringify([typeof entry === 'string' ? { entry } : { at }, key]);
    if (reported.has(seen)) continue;
    reported.add(seen);
    const suggestion = nearestKey(key, declared);
    InternalLogger.warn({ path: `${at}.${key}`, service: type.name, ...(typeof entry === 'string' ? { entry } : {}), ...(suggestion === undefined ? {} : { suggestion }) }, UNKNOWN_KEY_MESSAGE, 'Configuration');
  }
}
