import Ajv, { _, str, type FuncKeywordDefinition, type Options } from 'ajv';
import { default as ajvFormats } from 'ajv-formats';
import { InternalLogger } from '@spinajs/internal-logger';

import { addKeywordPluginsOnUse } from './ajv-plugins.js';

/** `$nameIn: 'targets'`: the value, or each item of it, is the `name` of an entry of that list at the root of the section. */
const NAME_IN: FuncKeywordDefinition = {
  keyword: '$nameIn',
  schemaType: 'string',
  error: {
    message: ({ data, schema, it }) =>
      str`names ${data}, but ${schema} has no entry ${_`(Array.isArray(${data}) ? "for each of them" : "of that name")`} (in ${_`(${it.parentData}.name ?? "an entry without a name")`})`,
  },
  validate: (list: string, names: unknown, _schema: unknown, context?: { rootData: object }) => {
    const entries: unknown = Reflect.get(context?.rootData ?? {}, list);
    return Array.isArray(entries) && [names].flat().every((name) => entries.some((entry: { name?: unknown } | null) => entry?.name === name));
  },
};

/** The Ajv instance configuration values are checked with; `overrides` replaces single options. */
export function createValidator(overrides: Options = {}) {
  const validator = new Ajv.default({
    logger: {
      log: (msg: string) => InternalLogger.info(msg, 'Configuration'),
      warn: (msg: string) => InternalLogger.warn(msg, 'Configuration'),
      error: (msg: string) => InternalLogger.error(msg, 'Configuration'),
    },

    // enable all errors on  validation, not only first one that occurred
    allErrors: true,

    // remove properties that are not defined in schema
    removeAdditional: true,

    // set default values if possible
    useDefaults: true,

    // The option coerceTypes allows you to have your data types coerced to the types specified in your schema type keywords
    coerceTypes: true,

    // allow rules across fields, eg. minimum: { $data: '1/min' }
    $data: true,
    ...overrides,
  });

  // add common formats validation eg: date time
  ajvFormats.default(validator);

  // in strict mode ajv will throw when
  // unknown keyword in schema is met
  // we use $configurationModule keyword to identify
  // to match config module with config schema
  validator.addKeyword('$configurationModule');
  validator.addKeyword(NAME_IN);

  // Last: the keywords added above would otherwise install the plugins at once.
  return addKeywordPluginsOnUse(validator);
}
