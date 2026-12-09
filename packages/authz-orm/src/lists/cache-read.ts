import { AuthzCacheTags, authzStorage } from '@spinajs/authz';
import type { AccessPlan, PlanTerm } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import type { IQueryStatement, PrincipalRead } from '@spinajs/orm';

import { ormLog } from '../host.js';
import type { AccessMarks } from '../marker.js';
import { planTermCompilers } from './terms.js';

/** The source authz-orm names in `principalScopes` and describes in `principalReads`. */
export const AUTHZ_SOURCE = 'authz';

/**
 * A reason of the deployment (which packages a process loads, which bus its domains ride), which no build or boot check
 * sees: the statement runs uncached and the log says so once per key.
 */
function unreachable(key: string, reason: string): PrincipalRead {
  ormLog().warnOnce(`cache-read:${key}`, { reason }, 'authz-orm: .cache() on .accessible() statements runs uncached: ${reason}');
  return { kind: 'uncached', reason };
}

const refused = (reason: string): PrincipalRead => ({ kind: 'refused', reason });
const uncached = (reason: string): PrincipalRead => ({ kind: 'uncached', reason });

function termTags(terms: readonly PlanTerm[]): { readonly tags: readonly string[] } | { readonly read: PrincipalRead } {
  const compilers = planTermCompilers();
  const tags: string[] = [];
  for (const term of terms) {
    const compiler = compilers.get(term.op);
    if (compiler === undefined || compiler.cacheTags === undefined) {
      return { read: refused(`the plan term ${term.op} cannot name the tags its rows rest on (${compiler?.constructor.name ?? 'no compiler'} has no cacheTags)`) };
    }
    const named = compiler.cacheTags(term.args);
    if (named === undefined) return { read: uncached(`the plan term ${term.op} cannot name its tags for this plan`) };
    tags.push(...named);
  }
  return { tags };
}

const planTerms = (plan: AccessPlan): readonly PlanTerm[] => (plan.kind === 'filter' ? [...(plan.permit === 'all' ? [] : plan.permit), ...plan.deny] : []);

// The plan's ttl was measured when the plan was made, and a plan is reused inside its request: cut it at validUntil as it is now.
function ttlLeft(plan: AccessPlan, ttlMs: number): number {
  const left = plan.kind === 'filter' && plan.validUntil !== undefined ? plan.validUntil.getTime() - Date.now() : Infinity;
  return Math.min(ttlMs, left);
}

/**
 * What the filter of `.accessible()` read, for a result cache (`BuilderContext.principalReads`): permanent reasons are
 * `refused` (caching such a statement is a programming error), reasons of this run `uncached`.
 */
export function accessRead(marks: AccessMarks, domain: string, plan: AccessPlan | undefined, statements: readonly IQueryStatement[]): PrincipalRead {
  if (marks.withAccess !== undefined || marks.withFields !== undefined) return refused('.withAccess() and .withFields() add a column decided per row and principal');
  if (marks.env !== undefined) return refused('an env passed to .accessible() decides facts the plan key does not hold');
  if (plan === undefined) return refused('.within() without .accessible() has no access plan to key and bound the rows by');
  if (authzStorage().getStore()?.AuthzRowFields === true) return uncached('the route filters fields per row (AuthzRowFields)');
  if (plan.cache === undefined) return uncached('the access plan may not be kept beyond its request');
  const terms = termTags(planTerms(plan));
  if ('read' in terms) return terms.read;
  const ttlMs = ttlLeft(plan, plan.cache.ttlMs);
  if (ttlMs <= 0) return uncached('the access plan has expired');
  if (!DI.hasImplementation(AuthzCacheTags)) return unreachable('renderer', 'no package carries authz changes to the cache: install @spinajs/authz-cache and set authz.bus.service to TagBusChangeBus');
  const tags = DI.resolve(AuthzCacheTags).render(domain, [...plan.cache.tags, ...terms.tags]);
  if (tags === undefined) return unreachable(`bus:${domain}`, `the changes of authz domain ${domain} do not reach the cache: its ChangeBus is not TagBusChangeBus`);
  return { kind: 'read', key: plan.cache.key, tags, ttlMs, statements };
}
