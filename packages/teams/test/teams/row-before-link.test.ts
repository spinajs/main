import * as chai from 'chai';
import 'mocha';
import { randomUUID } from 'node:crypto';

import { AuthzAdminFailure, SYSTEM } from '@spinajs/authz';
import type { AuthzCommand, AuthzCommandResult, Principal } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import { DateTime } from 'luxon';

import { Group, GroupService, Team, TeamService } from '../../src/index.js';
import type { TeamView } from '../../src/index.js';
import { asSystem, execute } from '../../src/host.js';
import { groupRef, teamRef } from '../../src/refs.js';
import { linkGroup } from '../../src/services/links.js';
import { failure, person, refOf, teamCreator } from '../support/people.js';
import { teamsStack } from '../support/stack.js';
import type { TeamsStack } from '../support/stack.js';

const expect = chai.expect;
const slug = (s: string) => `${s}-${randomUUID().slice(0, 8)}`;

/** The id of the object whose member set `c` grants a role to, for a set of `type`. */
function setGrantOf(c: AuthzCommand, type: 'group' | 'team'): string | undefined {
  if (c.kind !== 'assignment.grant' || !('set' in c.subject)) return undefined;
  const scope = c.subject.set.scope;
  return scope.type === type ? scope.id : undefined;
}

const groupRow = (id: string) => asSystem(() => Group.where('id', id).first());
const teamRow = (id: string) => asSystem(() => Team.where('id', id).first());
const refused = (message: string): readonly AuthzCommandResult[] => [{ ok: false, kind: 'assignment.grant', error: { code: 'forbidden', message, field: 'subject' } }];

describe('teams: the row first, then the link of its member set', function () {
  let stack: TeamsStack;
  let teams: TeamService;
  let groups: GroupService;
  let original: TeamsStack['admin']['execute'];
  // Answers a batch instead of AuthzAdmin when it returns results; sees every batch either way.
  let intercept: ((commands: readonly AuthzCommand[]) => Promise<readonly AuthzCommandResult[] | undefined>) | undefined;

  before(async () => {
    stack = await teamsStack();
    teams = await DI.resolve<TeamService>(TeamService);
    groups = await DI.resolve<GroupService>(GroupService);
    original = stack.admin.execute.bind(stack.admin);
    stack.admin.execute = async (actor, commands, opts) => (await intercept?.(commands)) ?? original(actor, commands, opts);
  });

  after(() => {
    stack.admin.execute = original;
  });

  afterEach(() => {
    intercept = undefined;
  });

  async function ownedTeam(): Promise<{ owner: Principal; team: TeamView }> {
    const owner = await teamCreator('owner');
    return { owner, team: await teams.createTeam(owner, { slug: slug('t'), name: 'T' }) };
  }

  it('inserts a group before it links the group to its team', async () => {
    const { owner, team } = await ownedTeam();
    const rowAtLink: boolean[] = [];
    intercept = async (commands) => {
      for (const c of commands) {
        const id = setGrantOf(c, 'group');
        if (id !== undefined) rowAtLink.push((await groupRow(id)) !== undefined);
      }
      return undefined;
    };
    const g = await groups.createGroup(owner, team.id, { slug: slug('g'), name: 'G' });
    expect(rowAtLink).to.deep.eq([true]);
    const u = person('u');
    await groups.addGroupMember(owner, g.id, refOf(u));
    expect(await stack.authz.can(u, 'team:read', teamRef(team.id))).to.eq(true);
  });

  it('inserts a sub-team before it links the sub-team to its parent; the owner is granted before the row', async () => {
    const creator = await teamCreator();
    const parent = await teams.createTeam(creator, { slug: slug('p'), name: 'P' });
    const rowAtLink: boolean[] = [];
    const rowAtOwner: boolean[] = [];
    intercept = async (commands) => {
      for (const c of commands) {
        const id = setGrantOf(c, 'team');
        if (id !== undefined) rowAtLink.push((await teamRow(id)) !== undefined);
        if (c.kind === 'assignment.grant' && c.role === 'team.owner' && c.scope.type === 'team') rowAtOwner.push((await teamRow(c.scope.id ?? '')) !== undefined);
      }
      return undefined;
    };
    await teams.createTeam(creator, { slug: slug('s'), name: 'S', parentId: parent.id });
    expect(rowAtLink).to.deep.eq([true]);
    expect(rowAtOwner).to.deep.eq([false]);
  });

  it('removes the new group again when its link is refused, and reports the link', async () => {
    const { owner, team } = await ownedTeam();
    let linked: string | undefined;
    intercept = async (commands) => {
      linked = commands.map((c) => setGrantOf(c, 'group')).find((id) => id !== undefined) ?? linked;
      return commands.some((c) => setGrantOf(c, 'group') !== undefined) ? refused('refused by the test') : undefined;
    };
    const err = await failure(groups.createGroup(owner, team.id, { slug: slug('g'), name: 'G' }));
    expect(err).to.be.instanceOf(AuthzAdminFailure);
    expect(err.message).to.contain('refused by the test');
    expect(linked).to.be.a('string');
    expect(await groupRow(linked ?? '')).to.eq(undefined);
  });

  it('removes the new sub-team and its owner again when its link is refused', async () => {
    const creator = await teamCreator();
    const parent = await teams.createTeam(creator, { slug: slug('p'), name: 'P' });
    let linked: string | undefined;
    intercept = async (commands) => {
      linked = commands.map((c) => setGrantOf(c, 'team')).find((id) => id !== undefined) ?? linked;
      return commands.some((c) => setGrantOf(c, 'team') !== undefined) ? refused('refused by the test') : undefined;
    };
    const err = await failure(teams.createTeam(creator, { slug: slug('s'), name: 'S', parentId: parent.id }));
    expect(err.message).to.contain('refused by the test');
    expect(await teamRow(linked ?? '')).to.eq(undefined);
    expect(await stack.rows('authz_assignment', { scope_type: 'team', scope_id: linked ?? '' })).to.deep.equal([]);
  });

  it('names both failures when the link is refused and the row cannot be removed', async () => {
    const { owner, team } = await ownedTeam();
    intercept = async (commands) => (commands.some((c) => setGrantOf(c, 'group') !== undefined) ? refused('refused by the test') : undefined);
    Reflect.set(Group.prototype, 'destroy', () => Promise.reject(new Error('delete failed in the test')));
    try {
      const err = await failure(groups.createGroup(owner, team.id, { slug: slug('g'), name: 'G' }));
      expect(err.message).to.contain('refused by the test').and.to.contain('delete failed in the test');
    } finally {
      Reflect.deleteProperty(Group.prototype, 'destroy');
    }
  });

  // What a crash between the insert and the link leaves: closed, and the documented batch repairs it.
  it('leaves an unlinked group closed: its members do not reach the team until the link is granted', async () => {
    const { owner, team } = await ownedTeam();
    const now = DateTime.now();
    const group = new Group({ id: randomUUID(), team_id: team.id, parent_id: null, slug: slug('g'), name: 'G', description: null, created_by: null, created_at: now, updated_at: now });
    await asSystem(() => group.insert());
    const u = person('u');
    await groups.addGroupMember(owner, group.id, refOf(u));
    expect(await stack.authz.can(u, 'group:read', groupRef(group.id))).to.eq(true);
    expect(await stack.authz.can(u, 'team:read', teamRef(team.id))).to.eq(false);

    await execute(SYSTEM, [linkGroup(group)], 'repair: link a group a crash left unlinked');
    expect(await stack.authz.can(u, 'team:read', teamRef(team.id))).to.eq(true);
  });
});
