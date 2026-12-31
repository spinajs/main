import type { ErrorObject } from 'ajv';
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

export function toViolations(module: string, schema: string, errors: ErrorObject[]): ConfigurationViolation[] {
  const violations: ConfigurationViolation[] = [];

  for (const e of errors) {
    if (isNameError(e)) continue;

    const segments = segmentsOf(e.instancePath);
    const key = keyOf(e);
    if (key !== undefined) segments.push(key);

    let message = e.message ?? e.keyword;
    if (e.keyword === 'propertyNames') {
      const detail = errors.filter((n) => isNameError(n) && n.instancePath === e.instancePath && n.propertyName === key).map((n) => n.message ?? n.keyword);
      message = `property name is invalid${detail.length ? `: ${detail.join(', ')}` : ''}`;
    }

    violations.push({ path: [module, ...segments].join('.'), schema, message });
  }

  return violations;
}
