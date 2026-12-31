import * as chai from 'chai';
import 'mocha';
import { randomUUID } from 'node:crypto';
import sinon from 'sinon';

import type { Principal } from '@spinajs/authz';
import { DI } from '@spinajs/di';

import { DefaultInvitationService, InvitationRefused, InvitationService, TeamInvitation, TeamService } from '../../src/index.js';
import { failure, person, teamCreator } from '../support/people.js';
import { teamsStack } from '../support/stack.js';
import type { TeamsStack } from '../support/stack.js';

const expect = chai.expect;

class FailingJoin extends DefaultInvitationService {
  protected override async join(): Promise<void> {
    throw new Error('test: the grant failed');
  }
}

describe('InvitationService.accept by several users at once', function () {
  let stack: TeamsStack;
  let teams: TeamService;
  let invitations: InvitationService;

  before(async () => {
    stack = await teamsStack();
    teams = DI.resolve(TeamService);
    invitations = DI.resolve(InvitationService);
  });

  afterEach(() => sinon.restore());

  async function link(maxUses: number | null): Promise<{ id: string; token: string }> {
    const owner: Principal = await teamCreator('owner');
    const team = await teams.createTeam(owner, { slug: `t-${randomUUID().slice(0, 8)}`, name: 'T' });
    const { invitation, token } = await invitations.create(owner, { teamId: team.id, role: 'team.member', maxUses });
    return { id: invitation.id, token };
  }

  const usesOf = async (id: string) => Number((await stack.rows('team_invitations', { id }))[0].uses);

  /** Somebody else's accept is counted right before each statement that changes the counter, from the `from`th on. */
  function raceUpdates(id: string, from = 1): void {
    const update = TeamInvitation.update.bind(TeamInvitation);
    let calls = 0;
    sinon.stub(TeamInvitation, 'update').callsFake((data) => {
      // One connection runs its statements in order, so this one runs first.
      if (++calls >= from) void stack.driver.update().in('team_invitations').increment('uses').where('id', id).execute();
      return update(data);
    });
  }

  it('counts an accept that others keep overtaking', async () => {
    const { id, token } = await link(null);
    raceUpdates(id);
    await invitations.accept(person('u'), token);
    expect(await usesOf(id)).to.equal(2);
    expect(await stack.rows('team_invitation_uses', { invitation_id: id })).to.have.length(1);
  });

  it('refuses an accept overtaken by the last use', async () => {
    const { id, token } = await link(1);
    raceUpdates(id);
    const e = await failure(invitations.accept(person('u'), token));
    expect((e as InvitationRefused).code).to.equal('used_up');
    expect(await stack.rows('team_invitation_uses', { invitation_id: id })).to.deep.equal([]);
  });

  it('a failed grant gives back its own use and no other', async () => {
    const { id, token } = await link(null);
    const service = new FailingJoin();
    raceUpdates(id, 2);
    expect((await failure(service.accept(person('u'), token))).message).to.equal('test: the grant failed');
    expect(await usesOf(id)).to.equal(1);
    expect(await stack.rows('team_invitation_uses', { invitation_id: id })).to.deep.equal([]);
  });

  for (const maxUses of [1, null]) {
    it(`answers both accepts of one user sent together (maxUses ${maxUses})`, async () => {
      const { id, token } = await link(maxUses);
      const user = person('u');
      const [first, second] = await Promise.all([invitations.accept(user, token), invitations.accept(user, token)]);
      expect(first.invitationId).to.equal(id);
      expect(second).to.deep.equal(first);
      expect(await usesOf(id)).to.equal(1);
      expect(await stack.rows('team_invitation_uses', { invitation_id: id })).to.have.length(1);
    });
  }

  it('lets no more users in than maxUses', async () => {
    const { id, token } = await link(3);
    const results = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => invitations.accept(person(`u${i}`), token)));
    const refused = results.filter((r) => r.status === 'rejected').map((r) => (r.reason as InvitationRefused).code);
    expect(refused).to.deep.equal(['used_up', 'used_up', 'used_up']);
    expect(await usesOf(id)).to.equal(3);
    expect(await stack.rows('team_invitation_uses', { invitation_id: id })).to.have.length(3);
  });
});
