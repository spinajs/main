import type { AuthnFacts } from '@spinajs/authn/contracts';
import { externalKeyOf } from './session-ids.js';

// The issuer's own entries of ISession.Data. A stored row is untrusted input: read them only through this file.
export const FACTS_KEY = 'authn:facts';
export const PENDING_KEY = 'authn:pending';

export interface StoredFacts {
  method: string;
  strategy: string;
  assurance: 'aal1' | 'aal2';
  mfa: string[];
  authenticatedAt: number;
  mfaAt?: number;
  external?: { provider: string; sid?: string };
}

const MAX_EXTERNAL_LENGTH = 255;

export const isExternalPart = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_EXTERNAL_LENGTH;

/** A well-formed external block, or undefined. */
export function externalOf(v: unknown): StoredFacts['external'] {
  const e = v as { provider?: unknown; sid?: unknown } | null | undefined;
  if (!e || typeof e !== 'object' || !isExternalPart(e.provider)) {
    return undefined;
  }
  return isExternalPart(e.sid) ? { provider: e.provider, sid: e.sid } : { provider: e.provider };
}

export function toStored(f: AuthnFacts): StoredFacts {
  const external = externalOf(f.external);
  return { method: f.method, strategy: f.strategy, assurance: f.assurance, mfa: [...f.mfa], authenticatedAt: f.authenticatedAt.getTime(), ...(f.mfaAt ? { mfaAt: f.mfaAt.getTime() } : {}), ...(external ? { external } : {}) };
}

export function readFacts(data: ReadonlyMap<string, unknown>): StoredFacts | null {
  const f = data.get(FACTS_KEY) as Partial<StoredFacts> | undefined;
  if (!f || typeof f.method !== 'string' || typeof f.strategy !== 'string' || (f.assurance !== 'aal1' && f.assurance !== 'aal2') || !Array.isArray(f.mfa) || typeof f.authenticatedAt !== 'number') {
    return null;
  }
  return f as StoredFacts;
}

/** ISession.ExternalKey of a row holding `data`. */
export function externalKeyOfData(data: ReadonlyMap<string, unknown>): string | undefined {
  const external = externalOf(readFacts(data)?.external);
  return external?.sid !== undefined ? externalKeyOf(external.provider, external.sid) : undefined;
}

export function readPendingSteps(data: ReadonlyMap<string, unknown>): readonly string[] | null {
  const steps = (data.get(PENDING_KEY) as { steps?: unknown } | undefined)?.steps;
  const known = Array.isArray(steps) ? steps.filter((s): s is string => typeof s === 'string') : [];
  return known.length > 0 ? Object.freeze(known) : null;
}
