import { DI } from '@spinajs/di';
import type { SelectQueryBuilder } from '@spinajs/orm';

/** The predicate a query middleware ahead of the guard ANDed to a select. */
export interface Confinement {
  readonly column: string;
  readonly value: unknown;
}

/**
 * Names the predicate a middleware ahead of the guard (order below 95) ANDed to `query` after moving the caller's
 * statements into one group, so a load by key with that predicate stays a single-object load. Nothing is registered by
 * default; `@spinajs/tenancy-orm/authz` registers one for tenant models.
 */
export abstract class GuardConfinement {
  public abstract confinedTo(query: SelectQueryBuilder): Confinement | undefined;
}

export function confinementOf(query: SelectQueryBuilder): Confinement | undefined {
  if (!DI.RootContainer.hasRegistered(GuardConfinement)) return undefined;
  for (const port of DI.resolve(Array.ofType(GuardConfinement))) {
    const found = port.confinedTo(query);
    if (found !== undefined) return found;
  }
  return undefined;
}
