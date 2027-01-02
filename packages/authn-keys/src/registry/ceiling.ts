import { isCeiling } from '@spinajs/authn/contracts';
import type { Ceiling } from '@spinajs/authn/contracts';
import { isPlainObject, parseIsoInstant } from '@spinajs/util';

const CEILING_FIELDS = ['roles', 'permissions', 'resources', 'expiresAt', 'reason'];

const hasNull = (o: object): boolean => Object.values(o).includes(null);

/** Stricter than `isCeiling`, where null counts as absent: in a stored limit that would read as "no limit", and so would a misspelled field. */
export function isStorableCeiling(v: unknown): v is Ceiling {
  return isCeiling(v) && Object.keys(v).every((k) => CEILING_FIELDS.includes(k)) && !hasNull(v) && !v.resources?.some(hasNull) && !Number.isNaN(v.expiresAt?.getTime());
}

/** The ceiling in a JSON value of authn_key.scope; undefined for any other value, which must never count as "no limit". */
export function ceilingOf(stored: unknown): Ceiling | undefined {
  if (!isPlainObject(stored)) {
    return undefined;
  }
  const scope = stored.expiresAt === undefined ? stored : { ...stored, expiresAt: parseIsoInstant(stored.expiresAt) ?? null };
  return isStorableCeiling(scope) ? Object.freeze(scope) : undefined;
}
