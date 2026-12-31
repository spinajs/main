import * as chai from 'chai';
import 'mocha';
import { randomUUID } from 'node:crypto';

import { AuthzAdminFailure, GLOBAL, SYSTEM } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { DI } from '@spinajs/di';

import { GroupService, InvitationService, TeamService } from '../../src/index.js';
import type { TeamView } from '../../src/index.js';
import { execute } from '../../src/host.js';
import { groupRef, teamRef } from '../../src/refs.js';
import { groupSet } from '../../src/subjects.js';
import { failure, person, refOf, teamCreator } from '../support/people.js';
import { teamsStack } from '../support/stack.js';
import type { TeamsStack } from '../support/stack.js';

const expect = chai.expect;
const slug = (s: string) => `${s}-${randomUUID().slice(0, 8)}`;

describe('Groups: a nested group gives the roles of every group above it', function () {
  let stack: TeamsStack;
  let teams: TeamService;
  let groups: GroupService;
  let invitations: InvitationService;

  before(async () => {
    stack = await teamsStack();
    teams = await DI.resolve<TeamService>(TeamService);
    groups = await DI.resolve<GroupService>(GroupService);
    invitations = await DI.resolve<InvitationService>(InvitationService);
  });

  const mayCreateTeams = (p: Principal) => stack.authz.can(p, 'team:create', GLOBAL);

  /** outer > middle > inner; `outer` holds teams.creator at $global. The owner covers it, tadm (team.admin) does not. */
  async function nested(held = true): Promise<{ owner: Principal; tadm: Principal; team: TeamView; outer: string; inner: string }> {
    const owner = await teamCreator('owner');
    const team = await teams.createTeam(owner, { slug: slug('t'), name: 'T' });
    const outer = await groups.createGroup(owner, team.id, { slug: slug('outer'), name: 'Outer' });
    const middle = await groups.createGroup(owner, team.id, { slug: slug('middle'), name: 'Middle', parentId: outer.id });
    const inner = await groups.createGroup(owner, team.id, { slug: slug('inner'), name: 'Inner', parentId: middle.id });
    if (held) await execute(SYSTEM, [{ kind: 'assignment.grant', subject: groupSet(outer.id), role: 'teams.creator', scope: GLOBAL }], 'test: outer holds teams.creator');
    const tadm = person('tadm');
    await teams.addTeamMember(owner, team.id, refOf(tadm), 'team.admin');
    return { owner, tadm, team, outer: outer.id, inner: inner.id };
  }

  const escalates = async (work: Promise<unknown>): Promise<void> => {
    const e = await failure(work);
    expect(e).to.be.instanceOf(AuthzAdminFailure);
    expect((e as AuthzAdminFailure).code).to.equal('escalation');
  };

  it('a team admin cannot give itself or others the role of the outer group through the inner one', async () => {
    const { tadm, inner } = await nested();
    const u = person('u');
    await escalates(groups.addGroupMember(tadm, inner, refOf(tadm)));
    await escalates(groups.addGroupMember(tadm, inner, refOf(u)));
    await escalates(teams.grant(tadm, refOf(tadm), 'group.manager', groupRef(inner)));
    expect([await mayCreateTeams(tadm), await mayCreateTeams(u)]).to.deep.equal([false, false]);
  });

  it('nor by an invitation into the inner group', async () => {
    const { owner, tadm, team, inner } = await nested();
    await escalates(invitations.create(tadm, { teamId: team.id, groupId: inner, role: 'group.member' }));
    const { token } = await invitations.create(owner, { teamId: team.id, groupId: inner, role: 'group.member' });
    const u = person('u');
    await invitations.accept(u, token);
    expect(await mayCreateTeams(u)).to.equal(true);
  });

  it('nor by granting the inner group membership to a group it belongs to', async () => {
    const { tadm, team, outer, inner } = await nested();
    const mine = await groups.createGroup(tadm, team.id, { slug: slug('mine'), name: 'Mine' });
    await groups.addGroupMember(tadm, mine.id, refOf(tadm));
    await escalates(teams.grant(tadm, { group: mine.id }, 'group.member', groupRef(inner)));
    await escalates(teams.grant(tadm, { group: mine.id }, 'group.member', groupRef(outer)));
    expect(await mayCreateTeams(tadm)).to.equal(false);
  });

  it('the actor who covers the role adds members, and so does a member of the inner group', async () => {
    const { owner, inner } = await nested();
    const mgr = person('mgr');
    await teams.grant(owner, refOf(mgr), 'group.manager', groupRef(inner));
    const u = person('u');
    await groups.addGroupMember(mgr, inner, refOf(u));
    expect(await mayCreateTeams(u)).to.equal(true);
  });

  it('a team admin fills nested groups that hold no role above its own', async () => {
    const { tadm, team, inner } = await nested(false);
    const u = person('u');
    await groups.addGroupMember(tadm, inner, refOf(u));
    await groups.addGroupMember(tadm, inner, refOf(tadm));
    expect(await stack.authz.can(u, 'team:read', teamRef(team.id))).to.equal(true);
  });

  it('taking someone out of the inner group takes the role: a team admin outside it cannot, a member can', async () => {
    const { owner, tadm, inner } = await nested();
    const [mgr, u] = [person('mgr'), person('u')];
    await teams.grant(owner, refOf(mgr), 'group.manager', groupRef(inner));
    await groups.addGroupMember(owner, inner, refOf(u));
    await escalates(groups.removeGroupMember(tadm, inner, refOf(u)));
    expect(await mayCreateTeams(u)).to.equal(true);
    await groups.removeGroupMember(mgr, inner, refOf(u));
    expect(await mayCreateTeams(u)).to.equal(false);
  });
});
