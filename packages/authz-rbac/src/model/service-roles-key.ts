/**
 * An `authz.rbac.serviceRoles` key: a principal key `<type>:<id>` (see `principalKey`), never a wildcard, whose
 * config roles would never be read. The schema quotes this pattern in its violation, hence the group names.
 */
export const SERVICE_ROLES_KEY = /^(?<type>[^:]+):(?<id>(?!\*$).+)$/;
