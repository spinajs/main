import Ajv from 'ajv';
import type { ValidateFunction } from 'ajv';
import { once } from '@spinajs/util';

const ajv = once(() => new Ajv.default({ logger: false, addUsedSchema: false }));
const compiled = new WeakMap<object, ValidateFunction>();

/**
 * The validator of a schema object, compiled once, without coercion or defaults. Ajv's strict mode is on and no format
 * is registered, so a misspelled keyword or any `format` throws here instead of passing every value.
 */
export function validatorOf(schema: object): ValidateFunction {
  const known = compiled.get(schema);
  if (known) return known;
  try {
    const validate = ajv().compile(schema);
    compiled.set(schema, validate);
    return validate;
  } finally {
    // Ajv's own cache would keep every schema object alive.
    ajv().removeSchema(schema);
  }
}
