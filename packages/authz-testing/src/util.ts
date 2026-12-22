import { GLOBAL, resourceKey } from '@spinajs/authz';
import type { PrincipalRef, ResourceRef } from '@spinajs/authz';
import { isStrictPlainObject } from '@spinajs/util';

export const sameRef = (a: ResourceRef, b: ResourceRef): boolean => resourceKey(a) === resourceKey(b);

export const samePrincipal = (a: PrincipalRef, b: PrincipalRef): boolean => a.type === b.type && a.id === b.id;

/** The design's default for a type no adapter or scope resolver knows (§5.6). */
export const defaultAncestors = (ref: ResourceRef): readonly ResourceRef[] => (sameRef(ref, GLOBAL) ? [GLOBAL] : [ref, GLOBAL]);

/** `over` wins; plain objects merge recursively, everything else is replaced. */
export function deepMerge(base: Readonly<Record<string, unknown>>, over: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) {
    out[k] = isStrictPlainObject(v) && isStrictPlainObject(out[k]) ? deepMerge(out[k] as Record<string, unknown>, v) : v;
  }
  return out;
}

/** Copies arrays and plain objects recursively; anything else (Date, class instance) is shared. */
export function clonePlain<T>(v: T): T {
  if (Array.isArray(v)) return v.map(clonePlain) as unknown as T;
  if (isStrictPlainObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clonePlain(x)])) as T;
  return v;
}

/** Freezes arrays and plain objects recursively; call it on copies (clonePlain), not on caller objects. */
export function deepFreeze<T>(v: T): T {
  if (v !== null && typeof v === 'object' && !Object.isFrozen(v) && (Array.isArray(v) || isStrictPlainObject(v))) {
    Object.freeze(v);
    for (const x of Object.values(v as object)) deepFreeze(x);
  }
  return v;
}
