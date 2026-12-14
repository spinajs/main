import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';

import { principalKey } from '@spinajs/authz';
import { testHost } from '@spinajs/authz-testing';
import { DI } from '@spinajs/di';

import { AmbientInvitationAcceptance, InvitationAcceptance, InvitationService, TeamInvitation, TeamInvitationUse, TeamService } from '../../src/index.js';
import { person, teamCreator } from '../support/people.js';
import { teamsStack } from '../support/stack.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

class RecordingAcceptance extends InvitationAcceptance {
  public readonly hashes: string[] = [];
  public refuse = false;

  public within<T>(tokenHash: string, accept: () => Promise<T>): Promise<T> {
    this.hashes.push(tokenHash);
    return this.refuse ? Promise.reject(new Error('accepted elsewhere')) : accept();
  }
}

describe('InvitationAcceptance', function () {
  this.timeout(60000);
  const acceptance = new RecordingAcceptance();
  let remove: () => void;

  before(async () => {
    await teamsStack();
    DI.RootContainer.uncache(InvitationAcceptance);
    remove = testHost.registerInRoot(InvitationAcceptance, testHost.instance(acceptance));
  });

  after(() => {
    remove();
    DI.RootContainer.uncache(InvitationAcceptance);
  });

  it('runs the acceptance as given by default', async () => {
    expect(await new AmbientInvitationAcceptance().within('hash', () => Promise.resolve('accepted'))).to.eq('accepted');
  });

  it('wraps everything after the token is hashed, and nothing is written when it refuses', async () => {
    const creator = await teamCreator();
    const teams = DI.resolve(TeamService);
    const invitations = DI.resolve(InvitationService);
    const team = await teams.createTeam(creator, { slug: `acceptance-${Date.now()}`, name: 'Acceptance' });
    const { invitation, token } = await invitations.create(creator, { teamId: team.id, role: 'team.member' });

    expect((await invitations.accept(person('guest'), token)).teamId).to.eq(team.id);
    expect(acceptance.hashes).to.have.length(1);
    expect(acceptance.hashes[0]).to.be.a('string').that.does.not.eq(token);

    acceptance.refuse = true;
    const other = person('other');
    try {
      await expect(invitations.accept(other, token)).to.be.rejectedWith('accepted elsewhere');
    } finally {
      acceptance.refuse = false;
    }
    expect(await TeamInvitationUse.query().where({ invitation_id: invitation.id, principal: principalKey(other) })).to.have.length(0);
    expect((await TeamInvitation.where('id', invitation.id).first())?.uses).to.eq(1);
  });
});
