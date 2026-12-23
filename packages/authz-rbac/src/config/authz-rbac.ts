// The schema defaults of authz.rbac and authz.token. Store names stay out: package config arrays concatenate, so a
// list here would add to the one the app or another package sets.
const authzRbac = {
  authz: {
    rbac: {
      roles: {},
      ladders: {},
      rules: [],
      groupPrincipal: { role: 'group.member', scopeType: 'group' },
      defaultRoles: [],
      anonymousRoles: [],
      serviceRoles: {},
      cache: { assignmentsTtlSeconds: 60, maxSubjects: 10_000, rolesCheckSeconds: 60 },
      maxSetDepth: 8,
      setsWithin: [],
    },
    token: {
      excludedRoles: [],
      rolePolicy: { service: 'OwnRolesTokenRolePolicy' },
    },
  },
};

export default authzRbac;
