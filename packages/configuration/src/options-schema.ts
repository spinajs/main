import type { SchemaObject } from 'ajv';
import _ from 'lodash';
import { ConfigVar } from '@spinajs/configuration-common';
import type { Class } from '@spinajs/di';
import { InternalLogger } from '@spinajs/internal-logger';

import { declaredKeysAt, nearestKey } from './dropped-keys.js';
import { InvalidConfiguration } from './exception.js';
import { findNonFinite } from './non-finite.js';
import { OPTIONS_CHECK } from './options-check.js';
import { createValidator } from './validator.js';
import { nonFiniteError, toViolations } from './violations.js';

const OPTIONS_SCHEMA = Symbol.for('spinajs:options-schema');

// What the entry itself holds, whatever class it picks.
const ENTRY_KEYS = ['service', 'name'];

const UNKNOWN_KEY_MESSAGE = 'Option ${path} is not declared by the options schema of ${service} and is passed on unchecked${?suggestion}; did you mean ${suggestion}?${/suggestion}';

// Own instances for each schema: one Ajv refuses a second schema of the same $id, which two copies of a package bring.
const VALIDATORS = new WeakMap<SchemaObject, ReturnType<typeof createValidator>>();

function validatorOf(schema: SchemaObject) {
  const validator = VALIDATORS.get(schema) ?? createValidator({ removeAdditional: false });
  VALIDATORS.set(schema, validator);
  return validator;
}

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
  const checked = copyKeysOf(options) as T;

  const refused = schemas.flatMap(({ name, schema }) => {
    const validator = validatorOf(schema);
    return validator.validate(schema, checked) ? [] : toViolations(at, name, validator.errors ?? [], schema);
  });
  // Ajv coerces '1e999' to Infinity; it refuses a number given as one by itself.
  const violations = refused.length !== 0 ? _.uniqBy(refused, (v) => `${v.path} ${v.message}`) : toViolations(at, type.name, findNonFinite(checked, true).map(nonFiniteError));
  const entry: unknown = Reflect.get(checked, 'name');
  if (violations.length !== 0) {
    const place = `${typeof entry === 'string' ? `entry ${entry}, ` : ''}class ${type.name}`;
    // Without the raw Ajv errors: the params of a $data rule hold the value of another key.
    throw new InvalidConfiguration(`Invalid configuration: ${violations.map((v) => `${v.path} ${v.message}`).join('; ')} ( ${place} )`, undefined, violations);
  }

  reportUnknown(type, schemas, checked, at);
  return checked;
}

// Subclass first, so that its defaults win.
function schemasOf(type: Class<unknown>): { name: string; schema: SchemaObject }[] {
  const found: { name: string; schema: SchemaObject }[] = [];
  for (let c: unknown = type; typeof c === 'function'; c = Object.getPrototypeOf(c)) {
    const schema = Reflect.getOwnMetadata(OPTIONS_SCHEMA, c) as SchemaObject | undefined;
    if (schema !== undefined) found.push({ name: schema.$id ?? c.name, schema });
  }
  return found;
}

// Lazy values are read, and a null key is left out as one that is not set. Class instances, functions and buffers stay as they are.
const copyOf = (value: unknown): unknown => {
  if (value instanceof ConfigVar) return copyOf(value.get());
  if (Array.isArray(value)) return value.map(copyOf);
  return _.isPlainObject(value) ? copyKeysOf(value as object) : value;
};

const copyKeysOf = (options: object): object => _.omitBy(_.mapValues(options, copyOf), (v) => _.isNil(v));

function reportUnknown(type: Class<unknown>, schemas: { schema: SchemaObject }[], checked: object, at: string): void {
  const declared = [...ENTRY_KEYS, ...schemas.flatMap(({ schema }) => declaredKeysAt(schema, []))];
  for (const key of _.difference(Object.keys(checked), declared)) {
    const suggestion = nearestKey(key, declared);
    InternalLogger.warn({ path: `${at}.${key}`, service: type.name, ...(suggestion === undefined ? {} : { suggestion }) }, UNKNOWN_KEY_MESSAGE, 'Configuration');
  }
}
