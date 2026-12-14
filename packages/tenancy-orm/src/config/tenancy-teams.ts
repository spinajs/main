import type { IConfigLike } from '@spinajs/configuration';

/** Team permissions inside tenants: `team:create` is checked at the tenant for a root team, and `tenant.admin` holds it. */
export const TEAMS_IN_TENANTS = {
  authz: {
    permissions: {
      'team:create': { types: ['tenant'] },
    },
    rbac: {
      roles: {
        'tenant.admin': { grants: ['team:create'] },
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
