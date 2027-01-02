import { isNonEmptyString, isPlainObject, _is_array, _is_array_of, _is_string, _max_length, _non_empty, _try_check_arg } from '@spinajs/util';
import type { ResourceRef, TokenScope } from '@spinajs/authn/contracts';

const MAX_SCOPE_ENTRIES = 1000;
const SCOPE_KEYS: readonly string[] = ['permissions', 'resources', 'agent'];
const RESOURCE_KEYS: readonly string[] = ['type', 'id'];

/** The scope a caller or a hook asks for. Keeps only the known keys; undefined: no limits; null: malformed. */
export function parseScope(scope: unknown, agent: boolean): TokenScope | undefined | null {
  if (scope === undefined) {
    return undefined;
  }
  if (!isPlainObject(scope)) {
    return null;
  }

  const out: { permissions?: string[]; resources?: ResourceRef[]; agent?: boolean } = {};

  if (scope.permissions !== undefined) {
    const [ok, permissions] = _try_check_arg(_is_array(), _max_length(MAX_SCOPE_ENTRIES), _is_array_of(_is_string(_non_empty())))(scope.permissions, 'scope.permissions');
    if (!ok) {
      return null;
    }
    out.permissions = [...(permissions as string[])];
  }

  if (scope.resources !== undefined) {
    const [ok, entries] = _try_check_arg(_is_array(), _max_length(MAX_SCOPE_ENTRIES))(scope.resources, 'scope.resources');
    if (!ok) {
      return null;
    }
    const resources: ResourceRef[] = [];
    for (const r of entries as unknown[]) {
      if (!isPlainObject(r) || !isNonEmptyString(r.type) || (r.id !== undefined && typeof r.id !== 'string')) {
        return null;
      }
      resources.push(r.id === undefined ? { type: r.type } : { type: r.type, id: r.id });
    }
    out.resources = resources;
  }

  if (agent) {
    out.agent = true;
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

const onlyKeys = (v: Record<string, unknown>, allowed: readonly string[]): boolean => Object.keys(v).every((k) => allowed.includes(k));

/**
 * A stored Scope read back: null when it is malformed or its agent flag disagrees with the row's kind. Rows can be
 * edited outside create, and a scope that read as "no limits" would widen the token.
 */
export function storedScope(stored: unknown, agent: boolean): TokenScope | undefined | null {
  if (stored === null || stored === undefined) {
    return agent ? null : undefined;
  }
  if (!isPlainObject(stored) || (agent ? stored.agent !== true : stored.agent !== undefined && stored.agent !== false)) {
    return null;
  }
  // parseScope drops unknown keys; on the read path an unknown key (a typo, a ceiling field such as roles) must not
  // turn into "no limits".
  if (!onlyKeys(stored, SCOPE_KEYS) || (Array.isArray(stored.resources) && !stored.resources.every((r) => isPlainObject(r) && onlyKeys(r, RESOURCE_KEYS)))) {
    return null;
  }
  return parseScope(stored, agent);
}
