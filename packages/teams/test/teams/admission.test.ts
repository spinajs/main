import * as chai from 'chai';
import 'mocha';

import { GLOBAL, SYSTEM } from '@spinajs/authz';
import type { AuthzCommand } from '@spinajs/authz';
import { testHost } from '@spinajs/authz-testing';
import { DI } from '@spinajs/di';
import { Forbidden } from '@spinajs/exceptions';

import { NoTeamMembershipHook, TeamMembershipHook, TeamService } from '../../src/index.js';
import type { TeamAdmission } from '../../src/index.js';
import { failure, person, refOf, teamCreator } from '../support/people.js';
import { teamsStack } from '../support/stack.js';

const expect = chai.expect;

class RecordingHook extends TeamMembershipHook {
  public readonly admissions: TeamAdmission[] = [];
  public extra: AuthzCommand[] = [];
  public refuse = false;

  public admit(admission: TeamAdmission): Promise<readonly AuthzCommand[]> {
    this.admissions.push(admission);
    return this.refuse ? Promise.reject(new Forbidden('admission refused')) : Promise.resolve(this.extra);
  }
}

describe('TeamMembershipHook', function () {
  this.timeout(60000);
  const hook = new RecordingHook();
  let remove: () => void;

  before(async () => {
    await teamsStack();
    DI.RootContainer.uncache(TeamMembershipHook);
    remove = testHost.registerInRoot(TeamMembershipHook, testHost.instance(hook));
  });

  after(() => {
    remove();
    DI.RootContainer.uncache(TeamMembershipHook);
  });

  it('adds nothing by default', async () => {
    expect(await new NoTeamMembershipHook().admit({ actor: SYSTEM, subject: { type: 'user', id: 'x' }, teamId: 't' })).to.deep.eq([]);
  });

  it('is asked when someone joins a team, and its commands run with the join', async () => {
    const creator = await teamCreator();
    const teams = DI.resolve(TeamService);
    const team = await teams.createTeam(creator, { slug: `admission-${Date.now()}`, name: 'Admission' });
    const newcomer = person('newcomer');
    hook.extra = [{ kind: 'assignment.grant', subject: refOf(newcomer), role: 'teams.creator', scope: GLOBAL }];

    await teams.addTeamMember(creator, team.id, refOf(newcomer));

    expect(hook.admissions.at(-1)).to.deep.include({ actor: creator, subject: refOf(newcomer), teamId: team.id });
    const { authz } = await teamsStack();
    expect(await authz.can(newcomer, 'team:create', GLOBAL)).to.eq(true);
    expect(await authz.can(newcomer, 'team:read', { type: 'team', id: team.id })).to.eq(true);
  });

  it('refuses the join when the hook refuses, and grants nothing', async () => {
    const creator = await teamCreator();
    const teams = DI.resolve(TeamService);
    const team = await teams.createTeam(creator, { slug: `refused-${Date.now()}`, name: 'Refused' });
    const outsider = person('outsider');
    hook.refuse = true;
    try {
      expect(await failure(teams.addTeamMember(creator, team.id, refOf(outsider)))).to.be.instanceOf(Forbidden);
    } finally {
      hook.refuse = false;
    }
    const { authz } = await teamsStack();
    expect(await authz.can(outsider, 'team:read', { type: 'team', id: team.id })).to.eq(false);
  });
});
