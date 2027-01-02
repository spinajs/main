import * as chai from 'chai';
import 'mocha';
import { randomUUID } from 'node:crypto';
import sinon from 'sinon';

import type { Principal } from '@spinajs/authz';
import { DI } from '@spinajs/di';

import { Group, GroupService, InvitationService, Team, TeamService } from '../src/index.js';
import type { TeamView } from '../src/index.js';
import { failure, person, teamCreator } from './support/people.js';
import { teamsStack } from './support/stack.js';

const expect = chai.expect;
const slug = (s: string) => `${s}-${randomUUID().slice(0, 8)}`;

describe('a failed read of a team or a group', function () {
  const busy = new Error('SQLITE_BUSY: database is locked');
  let teams: TeamService;
  let groups: GroupService;
  let invitations: InvitationService;

  before(async () => {
    await teamsStack();
    teams = DI.resolve(TeamService);
    groups = DI.resolve(GroupService);
    invitations = DI.resolve(InvitationService);
  });

  afterEach(() => sinon.restore());

  async function ownedTeam(): Promise<{ owner: Principal; team: TeamView }> {
    const owner = await teamCreator('owner');
    return { owner, team: await teams.createTeam(owner, { slug: slug('t'), name: 'T' }) };
  }

  /** Only the read of this row fails; other rows load as usual. */
  function failTeam(id: string): void {
    sinon.stub(Team, 'where').callThrough().withArgs(sinon.match.same('id'), sinon.match.same(id)).throws(busy);
  }

  function failGroup(id: string): void {
    sinon.stub(Group, 'where').callThrough().withArgs(sinon.match.same('id'), sinon.match.same(id)).throws(busy);
  }

  it('is not an unknown invitation', async () => {
    const { owner, team } = await ownedTeam();
    const group = await groups.createGroup(owner, team.id, { slug: slug('g'), name: 'G' });
    const intoTeam = await invitations.create(owner, { teamId: team.id, role: 'team.member' });
    const intoGroup = await invitations.create(owner, { teamId: team.id, groupId: group.id, role: 'group.member' });
    const guest = person('guest');

    failTeam(team.id);
    expect(await failure(invitations.accept(guest, intoTeam.token))).to.equal(busy);
    sinon.restore();
    failGroup(group.id);
    expect(await failure(invitations.accept(guest, intoGroup.token))).to.equal(busy);
    sinon.restore();

    expect((await invitations.accept(guest, intoTeam.token)).teamId).to.equal(team.id);
  });

  it('is not a missing group', async () => {
    const { owner, team } = await ownedTeam();
    const group = await groups.createGroup(owner, team.id, { slug: slug('g'), name: 'G' });
    failTeam(team.id);
    expect(await failure(groups.getGroup(owner, group.id))).to.equal(busy);
  });

  it('is not a missing parent group', async () => {
    const { owner, team } = await ownedTeam();
    const parent = await groups.createGroup(owner, team.id, { slug: slug('p'), name: 'P' });
    failGroup(parent.id);
    expect(await failure(groups.createGroup(owner, team.id, { slug: slug('c'), name: 'C', parentId: parent.id }))).to.equal(busy);
  });

  it('is not a deleted parent team', async () => {
    const { owner, team } = await ownedTeam();
    const child = await teams.createTeam(owner, { slug: slug('c'), name: 'C', parentId: team.id });
    await teams.deleteTeam(owner, child.id);
    failTeam(team.id);
    expect(await failure(teams.restoreTeam(owner, child.id))).to.equal(busy);
  });
});
