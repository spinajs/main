import * as chai from 'chai';
import 'mocha';
import { randomUUID } from 'node:crypto';

import { AccessDenied, AuthzAdminFailure, GLOBAL, SYSTEM } from '@spinajs/authz';
import type { Principal, ResourceRef } from '@spinajs/authz';
import { MembershipStore } from '@spinajs/authz-rbac';
import type { AssignmentSubject } from '@spinajs/authz-rbac';
import { DI } from '@spinajs/di';

import { GroupService, TeamService } from '../../src/index.js';
import type { TeamView } from '../../src/index.js';
import { execute } from '../../src/host.js';
import { groupRef, teamRef } from '../../src/refs.js';
import { groupSet, teamSet } from '../../src/subjects.js';
import { failure, person, refOf, teamCreator } from '../support/people.js';
import { teamsStack } from '../support/stack.js';
import type { TeamsStack } from '../support/stack.js';

const expect = chai.expect;
const slug = (s: string) => `${s}-${randomUUID().slice(0, 8)}`;

describe('Nesting a group or team gives no role its actor could not grant', function () {
  let stack: TeamsStack;
  let teams: TeamService;
  let groups: GroupService;

  before(async () => {
    stack = await teamsStack();
    teams = await DI.resolve<TeamService>(TeamService);
    groups = await DI.resolve<GroupService>(GroupService);
  });

  const mayCreateTeams = (p: Principal) => stack.authz.can(p, 'team:create', GLOBAL);
  const mayUpdate = (p: Principal, team: TeamView) => stack.authz.can(p, 'team:update', teamRef(team.id));
  const mayRead = (p: Principal, team: TeamView) => stack.authz.can(p, 'team:read', teamRef(team.id));
  const holds = (subject: AssignmentSubject, role: string, scope: ResourceRef, expiresAt?: Date) => execute(SYSTEM, [{ kind: 'assignment.grant', subject, role, scope, ...(expiresAt ? { expiresAt } : {}) }], 'test: a set holds a role');
  const newTeam = (by: Principal, parentId?: string) => teams.createTeam(by, { slug: slug('t'), name: 'T', parentId });
  const newGroup = (by: Principal, team: TeamView, parentId?: string) => groups.createGroup(by, team.id, { slug: slug('g'), name: 'G', parentId });

  const refuses = async (code: string, work: Promise<unknown>): Promise<void> => {
    const e = await failure(work);
    expect(e).to.be.instanceOf(AuthzAdminFailure);
    expect((e as AuthzAdminFailure).code, e.message).to.equal(code);
  };

  const inSetOf = async (p: Principal, group: string): Promise<boolean> => {
    const store = await DI.resolve<MembershipStore>(MembershipStore);
    return (await store.setsOf([`${p.type}:${p.id}`], new Date())).some((m) => m.setKey === `group:${group}#group.member`);
  };

  /** A team with outer, inner below it; `outer` holds teams.creator at $global. `tadm` is a team.admin, `mgr` a group.manager of `own`. */
  async function withOuter(held = true) {
    const owner = await teamCreator('owner');
    const team = await newTeam(owner);
    const outer = await newGroup(owner, team);
    const inner = await newGroup(owner, team, outer.id);
    if (held) await holds(groupSet(outer.id), 'teams.creator', GLOBAL);
    const tadm = person('tadm');
    await teams.addTeamMember(owner, team.id, refOf(tadm), 'team.admin');
    const mine = await newGroup(tadm, team);
    await groups.addGroupMember(tadm, mine.id, refOf(tadm));
    const own = await newGroup(owner, team);
    const mgr = person('mgr');
    await teams.grant(owner, refOf(mgr), 'group.manager', groupRef(own.id));
    return { owner, team, outer, inner, tadm, mine, mgr, own };
  }

  /** A team whose member set is team.admin of another team, `secret`. */
  async function withSharedTeam() {
    const owner = await teamCreator('owner');
    const [secret, team] = [await newTeam(owner), await newTeam(owner)];
    await holds(teamSet(team.id), 'team.admin', teamRef(secret.id));
    return { owner, secret, team };
  }

  describe('refused', () => {
    it('moveGroup below a group holding a role a team.admin does not cover, at any depth', async () => {
      const { tadm, mine, outer, inner } = await withOuter();
      await refuses('escalation', groups.moveGroup(tadm, mine.id, { parentId: outer.id }));
      await refuses('escalation', groups.moveGroup(tadm, mine.id, { parentId: inner.id }));
      expect(await mayCreateTeams(tadm)).to.equal(false);
      expect((await groups.getGroup(tadm, mine.id)).parentId).to.equal(null);
    });

    it('moveGroup by a group.manager below a group whose members it may not manage, whatever that group holds', async () => {
      for (const held of [false, true]) {
        const { owner, mgr, own, outer, inner } = await withOuter(held);
        for (const parent of [outer, inner]) expect(await failure(groups.moveGroup(mgr, own.id, { parentId: parent.id }))).to.be.instanceOf(AccessDenied);
        expect(await mayCreateTeams(mgr)).to.equal(false);
        expect(await inSetOf(mgr, own.id)).to.equal(true);
        expect(await inSetOf(mgr, outer.id)).to.equal(false);

        // Nor from one group of the team to another.
        const third = await newGroup(owner, await teams.getTeam(owner, (await groups.getGroup(owner, own.id)).teamId));
        await groups.moveGroup(owner, own.id, { parentId: third.id });
        expect(await failure(groups.moveGroup(mgr, own.id, { parentId: outer.id }))).to.be.instanceOf(AccessDenied);
        expect((await groups.getGroup(mgr, own.id)).parentId).to.equal(third.id);
      }
    });

    it('addGroupMember of a group or a team', async () => {
      const { tadm, mine, team, outer, inner } = await withOuter();
      await refuses('escalation', groups.addGroupMember(tadm, outer.id, { group: mine.id }));
      await refuses('escalation', groups.addGroupMember(tadm, inner.id, { group: mine.id }));
      const other = await teamCreator('other');
      await refuses('escalation', groups.addGroupMember(tadm, outer.id, { team: (await newTeam(other)).id }));
      expect(await mayCreateTeams(tadm)).to.equal(false);
      expect((await groups.listGroups(tadm, team.id)).total).to.equal(4);
    });

    it('createGroup below such a group', async () => {
      const { tadm, team, inner } = await withOuter();
      await refuses('escalation', newGroup(tadm, team, inner.id));
      expect((await groups.listGroups(tadm, team.id)).total).to.equal(4);
    });

    it('createTeam and moveTeam below a team whose members hold a role elsewhere', async () => {
      const { secret, team } = await withSharedTeam();
      const weak = await teamCreator('weak');
      await refuses('forbidden', newTeam(weak, team.id));
      const mine = await newTeam(weak);
      await refuses('forbidden', teams.moveTeam(weak, mine.id, team.id));
      expect(await mayUpdate(weak, secret)).to.equal(false);
      expect((await teams.getTeam(weak, mine.id)).parentId).to.equal(null);
    });

    it('nor two levels below it', async () => {
      const { owner, secret, team } = await withSharedTeam();
      const middle = await newTeam(owner, team.id);
      const weak = await teamCreator('weak');
      await refuses('forbidden', newTeam(weak, middle.id));
      expect(await mayUpdate(weak, secret)).to.equal(false);
    });

    it('below a group that was made a member of another team by hand', async () => {
      const { owner, tadm, mine, team } = await withOuter(false);
      const secret = await newTeam(owner);
      const shared = await newGroup(owner, team);
      await teams.addTeamMember(owner, secret.id, { group: shared.id });
      await refuses('escalation', groups.moveGroup(tadm, mine.id, { parentId: shared.id }));
      expect(await mayRead(tadm, secret)).to.equal(false);
    });

    it('below a set whose place in the membership closure was lost', async () => {
      const { tadm, mine, own, outer, inner } = await withOuter();
      const forget = (group: string) => stack.driver.del().from('authz_subject_membership').where('member_key', `group:${group}#group.member`);
      await forget(inner.id);
      await refuses('escalation', groups.moveGroup(tadm, mine.id, { parentId: inner.id }));
      // The rows say own lies in outer, the closure does not: its members hold nothing yet, and a move would change that.
      await holds(groupSet(own.id), 'group.member', groupRef(outer.id));
      await forget(own.id);
      await refuses('escalation', groups.moveGroup(tadm, own.id, { parentId: outer.id }));
    });

    it('the owner of the team too, below a set whose role gives under a condition what the owner lacks', async () => {
      const { owner, team, outer, own } = await withOuter(false);
      await holds(groupSet(outer.id), 'team.stepup', teamRef(team.id));
      await refuses('escalation', groups.addGroupMember(owner, outer.id, refOf(person('p'))));
      await refuses('escalation', groups.moveGroup(owner, own.id, { parentId: outer.id }));
      await refuses('escalation', newGroup(owner, team, outer.id));
    });

    it('a move that would outlast a membership that ends', async () => {
      const { tadm, own, outer, inner } = await withOuter();
      await holds(groupSet(own.id), 'group.member', groupRef(outer.id), new Date(Date.now() + 3_600_000));
      await refuses('escalation', groups.moveGroup(tadm, own.id, { parentId: inner.id }));
    });
  });

  describe('allowed', () => {
    it('structure work below parents that hold no role', async () => {
      const { owner, tadm, mine, mgr, own, outer, inner, team } = await withOuter(false);
      await groups.moveGroup(tadm, mine.id, { parentId: inner.id });
      await teams.grant(owner, refOf(mgr), 'group.manager', groupRef(outer.id));
      await groups.moveGroup(mgr, own.id, { parentId: outer.id });
      await groups.addGroupMember(tadm, outer.id, { team: (await newTeam(await teamCreator('other'))).id });
      await newGroup(tadm, team, inner.id);
      expect((await groups.getGroup(mgr, own.id)).parentId).to.equal(outer.id);
    });

    it('the owner of the team, below a role whose condition covers a permission the owner has', async () => {
      const { owner, team, outer, own } = await withOuter(false);
      await holds(groupSet(outer.id), 'team.own-stepup', teamRef(team.id));
      await groups.moveGroup(owner, own.id, { parentId: outer.id });
    });

    it('a teams.creator creates and moves sub-teams at any depth', async () => {
      const root = await newTeam(await teamCreator('owner'));
      const weak = await teamCreator('weak');
      const child = await newTeam(weak, root.id);
      const grandchild = await newTeam(weak, child.id);
      const moved = await teams.moveTeam(weak, (await newTeam(weak)).id, grandchild.id);
      expect(moved.parentId).to.equal(grandchild.id);
      expect(await mayRead(weak, root)).to.equal(true);
    });

    it('an actor who covers the role', async () => {
      const { owner, mine, own, outer, inner, team, tadm } = await withOuter();
      await groups.moveGroup(owner, mine.id, { parentId: inner.id });
      await groups.addGroupMember(owner, outer.id, { group: own.id });
      await newGroup(owner, team, outer.id);
      expect(await mayCreateTeams(tadm)).to.equal(true);

      const shared = await withSharedTeam();
      const sub = await newTeam(shared.owner, shared.team.id);
      await teams.moveTeam(shared.owner, sub.id, null);
      await teams.moveTeam(shared.owner, sub.id, shared.team.id);
    });

    it('a team.admin adds top-level groups to a team whose members hold a role elsewhere', async () => {
      const { owner, secret, team } = await withSharedTeam();
      const tadm = person('tadm');
      await teams.addTeamMember(owner, team.id, refOf(tadm), 'team.admin');
      await newGroup(tadm, team);
      expect(await mayUpdate(tadm, secret)).to.equal(true);
    });

    it('structure work below a group that holds a deny role only', async () => {
      const { tadm, own, outer } = await withOuter(false);
      await holds(groupSet(outer.id), 'teams.blocked', GLOBAL);
      await groups.moveGroup(tadm, own.id, { parentId: outer.id });
    });

    it('a move that gives the group nothing it did not have', async () => {
      const { owner, tadm, mgr, own, outer, inner } = await withOuter();
      await groups.moveGroup(owner, own.id, { parentId: inner.id });
      await groups.moveGroup(tadm, own.id, { parentId: outer.id });
      const moved = await groups.moveGroup(mgr, own.id, { parentId: null });
      expect(moved.parentId).to.equal(null);
      expect(await mayCreateTeams(mgr)).to.equal(false);
    });

    it('below a role that has expired, and SYSTEM anywhere', async () => {
      const { tadm, mgr, own, mine, outer, inner, team } = await withOuter();
      await groups.moveGroup(SYSTEM, mine.id, { parentId: outer.id });
      await groups.addGroupMember(SYSTEM, outer.id, { group: mine.id });
      await newGroup(SYSTEM, team, inner.id);
      const { team: shared } = await withSharedTeam();
      await teams.createTeam(SYSTEM, { slug: slug('t'), name: 'T', parentId: shared.id, owner: refOf(mgr) });

      const rows = await stack.rows('authz_assignment', { subject_id: outer.id, role: 'teams.creator' });
      expect(rows).to.have.length(1);
      await stack.driver
        .update()
        .in('authz_assignment')
        .update({ expires_at: '2020-01-01 00:00:00' })
        .where('id', rows[0].id as string);
      await groups.moveGroup(tadm, own.id, { parentId: outer.id });
    });
  });
});
