import type { ErrorObject } from 'ajv';
import _ from 'lodash';
import { unescapeJsonPointer } from '@spinajs/util';

import type { ConfigurationViolation } from './exception.js';

export const segmentsOf = (instancePath: string): string[] =>
  instancePath
    .split('/')
    .filter((p) => p !== '')
    .map(unescapeJsonPointer);

export const nonFiniteError = (instancePath: string): ErrorObject => ({ keyword: 'type', instancePath, schemaPath: '#', params: { type: 'finite number' }, message: 'must be a finite number' });

// Ajv tags the sub-errors of a propertyNames check with `propertyName`; the check itself reports the key in `params`.
const isNameError = (e: ErrorObject) => e.propertyName !== undefined;

const keyOf = (e: ErrorObject) => {
  const p = e.params as { missingProperty?: string; additionalProperty?: string; propertyName?: string };
  return p.missingProperty ?? p.additionalProperty ?? p.propertyName;
};

// Looked up in the schema: Ajv's `verbose` would report the node, but also put the refused value into every error.
const refusedKeyText = (e: ErrorObject, source: object | undefined): string | undefined => {
  if (e.keyword !== 'not') return undefined;
  const node = _.get(source, segmentsOf(decodeURIComponent(e.schemaPath.slice(1))).slice(0, -1)) as { not?: unknown; description?: string } | undefined;
  return _.isEqual(node?.not, {}) ? node?.description : undefined;
};

/** `source` is the schema the errors come from: a key it refuses with `{ not: {}, description }` is reported with the description. */
export function toViolations(module: string, schema: string, errors: ErrorObject[], source?: object): ConfigurationViolation[] {
  const violations: ConfigurationViolation[] = [];

  for (const e of errors) {
    if (isNameError(e)) continue;

    const segments = segmentsOf(e.instancePath);
    const key = keyOf(e);
    if (key !== undefined) segments.push(key);

    let message = refusedKeyText(e, source) ?? e.message ?? e.keyword;
    if (e.keyword === 'propertyNames') {
      const detail = errors.filter((n) => isNameError(n) && n.instancePath === e.instancePath && n.propertyName === key).map((n) => n.message ?? n.keyword);
      message = `property name is invalid${detail.length ? `: ${detail.join(', ')}` : ''}`;
    }

    violations.push({ path: [module, ...segments].join('.'), schema, message });
  }

  return violations;
}
