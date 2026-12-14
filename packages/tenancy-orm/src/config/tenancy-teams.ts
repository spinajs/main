import type { IConfigLike } from '@spinajs/configuration';

/**
 * Team permissions inside tenants: `team:create` at the tenant creates a root team; `team:members.admit` at a team adds
 * someone who is not a member of the tenant yet. Both declare `tenant`: the admin guard counts a permission granted at
 * a scope of an undeclared type as not held.
 */
export const TEAMS_IN_TENANTS = {
  authz: {
    permissions: {
      'team:create': { types: ['tenant'] },
      'team:members.admit': { types: ['team', 'tenant'], description: 'Add to this team someone who is not a member of its tenant yet' },
    },
    rbac: {
      roles: {
        'tenant.admin': { grants: ['team:create', 'team:members.admit'] },
        'team.admin': { grants: ['team:members.admit'] },
      },
    },
  },
};

function teamsInstalled(): boolean {
  try {
    import.meta.resolve('@spinajs/teams');
    return true;
  } catch {
    return false;
  }
}

const tenancyTeams: IConfigLike = {
  // A package config file loads whether or not @spinajs/teams is installed, and a grant of a permission nobody
  // declares fails the authz boot.
  onConfigLoad: () => Promise.resolve(teamsInstalled() ? TEAMS_IN_TENANTS : {}),
};

export default tenancyTeams;
