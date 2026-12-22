import { Group, Team, TeamInvitation, TeamInvitationUse } from '@spinajs/teams';

// Root teams hang under their tenant through the tenant parent the authz entry registers; it registers its parent
// source again on every registerTenantModel(), which clears the entries authz-orm built before.
import '../authz/index.js';
import { registerTenantModel } from '../decorators.js';

// One call per class: the build reads the model only from a call that names it (TEN016).
registerTenantModel(Team);
registerTenantModel(Group);
registerTenantModel(TeamInvitation);
registerTenantModel(TeamInvitationUse);

// Registers TenantTeamRootScope as the TeamRootScope of @spinajs/teams.
export { TenantTeamRootScope } from './root-scope.js';
export { TEAMS_IN_TENANTS } from '../config/tenancy-teams.js';
// Registers the migration of the four team tables.
export { TeamsTenancy_2026_12_01_00_00_00 } from '../migrations/TeamsTenancy_2026_12_01_00_00_00.js';
export { TEAM_MEMBERS_ADMIT } from './names.js';
// Registers TenantTeamMembershipHook as the TeamMembershipHook: joining a team makes a tenant member.
export { TenantTeamMembershipHook, holdsDirectly } from './membership.js';
// Registers TenantTeamGrantHook: inside a tenant, a team or group role goes only to a member of the tenant.
export { TenantTeamGrantHook } from './grant-hook.js';
export { tenancyAuthzContainer } from '../authz/host.js';
export { removeTenantMember } from './removal.js';
// Registers TeamsTenantMembership as the TenantMembership.
export { TeamsTenantMembership } from './members.js';
export type { RemovedFromTenant } from './removal.js';
export { purgeTenantTeams } from './purge.js';
// Registers TenantInvitationAcceptance: an invitation is accepted inside its own tenant, found by its token hash.
export { TenantInvitationAcceptance } from './acceptance.js';
// Registers TenantTeamsPart as a TenantDataPart.
export { TenantTeamsPart } from './lifecycle.js';
