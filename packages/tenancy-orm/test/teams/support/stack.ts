import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { ScopeAttributeStore, WritableScopeAttributeStore } from '@spinajs/authz';
import { DbScopeAttributeStore } from '@spinajs/authz-orm';
import { testHost } from '@spinajs/authz-testing';
import { DI } from '@spinajs/di';
import { GroupService, InvitationService, TeamService } from '@spinajs/teams';

import '../../../src/teams/index.js';
import tenancyAuthz from '../../../src/config/tenancy-authz.js';
import { TEAMS_IN_TENANTS } from '../../../src/config/tenancy-teams.js';
import { APP_AUTHZ, bootAuthzStack } from '../../authz/support/stack.js';
import type { AuthzStack } from '../../authz/support/stack.js';

export const TEAMS_CONFIG = {
  tenancy: true,
  membership: { subTeamsInParent: true },
  deletion: { graceDays: 30 },
  invitations: { secret: 'tenancy-orm-teams-test-invitation-secret-32+', defaultTtlHours: 168, subject: 'You are invited to join a team' },
};

/** The `authz` part of the teams package config file, which its package exports do not reach. */
async function teamsFragment(): Promise<Record<string, unknown>> {
  const lib = dirname(fileURLToPath(import.meta.resolve('@spinajs/teams')));
  const loaded = (await import(pathToFileURL(join(lib, 'config', 'teams.js')).href)) as { default: { authz: Record<string, unknown> } };
  return loaded.default.authz;
}

/** What an app using teams registers: the scope attribute store the archived flag is kept in. */
function registerTeamsPorts(): void {
  const attributes = new DbScopeAttributeStore();
  DI.RootContainer.register(testHost.instance(attributes)).as(ScopeAttributeStore);
  DI.RootContainer.register(testHost.instance(attributes)).as(WritableScopeAttributeStore);
}

// Held next to team.member (the tests grant both): they add team:members.manage, team:invitations.manage for the
// inviter or team:create for the founder, and nothing that admits a newcomer.
const HELPER_ROLE = {
  rbac: {
    roles: {
      'team.helper': { scopeTypes: ['team'], grants: ['team:read', 'group:read', 'team:members.manage'] },
      'team.inviter': { scopeTypes: ['team'], grants: ['team:read', 'group:read', 'team:members.manage', 'team:invitations.manage'] },
      'team.founder': { scopeTypes: ['team'], grants: ['team:read', 'group:read', 'team:create'] },
    },
  },
};

// Small enough that removal.test.ts reaches it with a handful of teams.
const SMALL_BATCHES = { admin: { maxBatch: 8 } };

/** The authz stack with teams inside tenants; once per mocha process. */
export async function teamsStack(): Promise<AuthzStack> {
  return bootAuthzStack([tenancyAuthz.authz, await teamsFragment(), TEAMS_IN_TENANTS.authz, APP_AUTHZ, HELPER_ROLE, SMALL_BATCHES], { teams: TEAMS_CONFIG }, registerTeamsPorts);
}

// The three services are no AsyncService, so DI.resolve answers them synchronously.
export const teamService = (): Promise<TeamService> => Promise.resolve(DI.resolve(TeamService));
export const groupService = (): Promise<GroupService> => Promise.resolve(DI.resolve(GroupService));
export const invitationService = (): Promise<InvitationService> => Promise.resolve(DI.resolve(InvitationService));
