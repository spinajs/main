import type { Ceiling } from '@spinajs/authn/contracts';
import { isPlainObject, isStringArray, parseIsoInstant } from '@spinajs/util';

const CEILING_KEYS = ['roles', 'permissions', 'resources', 'expiresAt', 'reason'];

/** The Ceiling shape, so a malformed scope never reaches storage. */
export function isCeiling(v: unknown): v is Ceiling {
  if (!isPlainObject(v) || Object.keys(v).some((k) => !CEILING_KEYS.includes(k))) {
    return false;
  }
  const resources = v.resources;
  return (v.roles === undefined || isStringArray(v.roles)) && (v.permissions === undefined || isStringArray(v.permissions)) && (resources === undefined || (Array.isArray(resources) && resources.every((r) => isPlainObject(r) && typeof r.type === 'string' && (r.id === undefined || typeof r.id === 'string')))) && (v.expiresAt === undefined || (v.expiresAt instanceof Date && !Number.isNaN(v.expiresAt.getTime()))) && (v.reason === undefined || typeof v.reason === 'string');
}

/** The ceiling in a JSON value of authn_key.scope; undefined for any other value, which must never count as "no limit". */
export function ceilingOf(stored: unknown): Ceiling | undefined {
  if (!isPlainObject(stored)) {
    return undefined;
  }
  const scope = stored.expiresAt === undefined ? stored : { ...stored, expiresAt: parseIsoInstant(stored.expiresAt) ?? null };
  return isCeiling(scope) ? Object.freeze(scope) : undefined;
}
