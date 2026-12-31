import type { Configuration } from '@spinajs/configuration';

export type RbacStoreKind = 'roles' | 'assignments' | 'rules' | 'links' | 'membership';

// The schema takes its defaults from here, membership excepted: it follows the assignment store the app names.
export const RBAC_STORE_DEFAULTS: Readonly<Record<RbacStoreKind, readonly string[]>> = Object.freeze({
  roles: Object.freeze(['ConfigRoleStore']),
  assignments: Object.freeze(['DbAssignmentStore']),
  rules: Object.freeze(['ConfigRuleStore']),
  links: Object.freeze(['DbLinkStore']),
  membership: Object.freeze(['DbMembershipStore']),
});

/** `authz.rbac.stores.<kind>` when the app sets it, else the default; duplicates dropped, order kept. */
export function rbacStoreNames(config: Pick<Configuration, 'get'>, kind: RbacStoreKind): readonly string[] {
  const configured = config.get<string[]>(['authz', 'rbac', 'stores', kind]);
  // The closure is derived from the assignment rows, so the DB table is the default only next to the DB assignment store.
  if (configured === undefined && kind === 'membership') return rbacStoreNames(config, 'assignments').includes('DbAssignmentStore') ? RBAC_STORE_DEFAULTS.membership : [];
  return [...new Set(configured)];
}
