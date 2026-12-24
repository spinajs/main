import type { IConfigLike } from '@spinajs/configuration';

import { TEAMS_IN_TENANTS } from '../teams/permissions.js';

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
