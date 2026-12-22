import { isPlainObject } from '@spinajs/util';
import type { PolicyIR } from './ir.js';

const hasExactKeys = (value: Record<string, unknown>, required: string[], optional: string[] = []): boolean => required.every((k) => Object.hasOwn(value, k)) && Object.keys(value).every((k) => required.includes(k) || optional.includes(k));

const COMBINE_ALGORITHMS = ['deny-overrides', 'permit-overrides', 'first-applicable'];

function isCombineEntry(value: unknown): boolean {
  if (!isPlainObject(value) || !hasExactKeys(value, ['algorithm'], ['models'])) return false;
  const { algorithm, models } = value;
  const known = (typeof algorithm === 'string' && COMBINE_ALGORITHMS.includes(algorithm)) || (isPlainObject(algorithm) && hasExactKeys(algorithm, ['opaque']) && typeof algorithm.opaque === 'string');
  return known && (models === undefined || (Array.isArray(models) && models.every((m) => typeof m === 'string')));
}

const isCombine = (value: unknown): boolean => isPlainObject(value) && hasExactKeys(value, ['default'], ['types']) && isCombineEntry(value.default) && (value.types === undefined || (isPlainObject(value.types) && Object.values(value.types).every(isCombineEntry)));

const isPrincipal = (value: unknown): boolean => isPlainObject(value) && hasExactKeys(value, ['ceiling', 'delegation', 'ancestry', 'roles'], ['companions']) && typeof value.ceiling === 'boolean' && typeof value.delegation === 'boolean' && typeof value.ancestry === 'string' && isPlainObject(value.roles) && (value.companions === undefined || value.companions === 'refuse');

function isPolicyIRShape(value: unknown): value is PolicyIR {
  if (!isPlainObject(value) || !hasExactKeys(value, ['version', 'types', 'permissions', 'caveats', 'combine', 'principal', 'opaque'])) return false;
  return value.version === 1 && isPlainObject(value.types) && isPlainObject(value.permissions) && isPlainObject(value.caveats) && Array.isArray(value.opaque) && isCombine(value.combine) && isPrincipal(value.principal);
}

/**
 * A policy IR file read back: the parsed JSON when its top level is the one `PolicyIR` has, undefined otherwise. Below the
 * top level nothing is checked: `validateIR` checks references only and throws on a malformed type or binding, so a reader
 * calls it next. Throws the `SyntaxError` of `JSON.parse` on text that is not JSON.
 */
export function parsePolicyIR(text: string): PolicyIR | undefined {
  const parsed: unknown = JSON.parse(text);
  return isPolicyIRShape(parsed) ? parsed : undefined;
}
