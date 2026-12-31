import Ajv, { type Options } from 'ajv';
import { default as ajvFormats } from 'ajv-formats';
import { InternalLogger } from '@spinajs/internal-logger';

import { addKeywordPluginsOnUse } from './ajv-plugins.js';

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

  // Last: the keywords added above would otherwise install the plugins at once.
  return addKeywordPluginsOnUse(validator);
}
