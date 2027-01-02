import * as chai from 'chai';
import 'mocha';
import { fixtureDsl, userPrincipal } from '@spinajs/authz-testing';
import type { HarnessSession, World } from '@spinajs/authz-testing';

import { GLOBAL, SYSTEM } from '@spinajs/authz';
import type { AuthzAdmin, AuthzCommand, AuthzCommandResult, AuthzService, Principal } from '@spinajs/authz';

import type { Assignment, AssignmentSubject } from '../../src/index.js';
import { rbacAdminHarness, rbacAdminStores } from './rbac-admin-harness.js';
import type { RbacAdminStores } from './rbac-admin-harness.js';

const expect = chai.expect;
const { ref, role, assignment } = fixtureDsl;

const NOW = new Date('2026-10-03T00:00:00.000Z');
const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);
const T1 = ref('team', 't1');
const [INNER, MIDDLE, OUTER, OTHER] = ['inner', 'middle', 'outer', 'other'].map((id) => ref('group', id));

const people = Object.fromEntries(['root', 'root2', 'lead', 'dave', 'gail', 'tina'].map((id) => [id, userPrincipal(id)]));
const { root, root2, lead, dave, gail, tina } = people;
const set = (scope: typeof INNER): AssignmentSubject => ({ set: { role: scope.type === 'team' ? 'team.member' : 'group.member', scope } });
const denying = (name: string, permissions: string[]) => ({ ...role(name, permissions), deny: true } as ReturnType<typeof role>);

interface Guard {
  readonly preventEscalation?: boolean;
  readonly keepHolders?: readonly { readonly role: string; readonly scopeType: string }[];
}

// lead manages every group and is a member of none; inner lies in middle, middle in outer.
const worldOf = (rows: readonly Assignment[], guard: Guard): World => ({
  now: NOW,
  permissions: [{ name: 'users:update' }, { name: 'secret:read' }, { name: 'team:read', types: ['team'] }, { name: 'group:read', types: ['group'] }, { name: 'authz:assignments.manage', types: ['team', 'group'] }, { name: 'authz:links.manage', types: ['team', 'group'] }],
  principals: people,
  scopes: [{ nodes: [{ ref: T1 }] }, { nodes: [INNER, MIDDLE, OUTER, OTHER].map((g) => ({ ref: g })) }],
  combine: fixtureDsl.combine('deny-overrides', 'rbac'),
  config: { admin: { guard } },
  rbac: {
    ladders: [{ name: 'team', roles: ['team.member', 'team.admin', 'team.owner'] }],
    roles: [role('root', ['users:update', 'secret:read', 'group:read', 'authz:assignments.manage', 'authz:links.manage']), role('auditor', ['secret:read']), role('reader', ['group:read']), role('tagged', [{ permission: 'secret:read', requiresTag: 'mfa' }]), denying('no-users', ['users:update']), role('team.member', ['team:read'], { subjectSet: true, ladder: 'team', scopeTypes: ['team'] }), role('team.admin', ['authz:assignments.manage'], { ladder: 'team', extends: ['team.member'], scopeTypes: ['team'] }), role('team.owner', [], { ladder: 'team', extends: ['team.admin'], scopeTypes: ['team'] }), role('group.member', ['group:read'], { subjectSet: true, scopeTypes: ['group'] }), role('group.editor', [], { extends: ['group.member'], scopeTypes: ['group'] }), role('group.lead', ['group:read', 'authz:assignments.manage', 'authz:links.manage'], { scopeTypes: ['group'] })],
    assignments: [assignment('a-root', root, 'root', GLOBAL), ...[INNER, MIDDLE, OUTER, OTHER].map((g) => assignment(`l-${g.id}`, lead, 'group.lead', g)), ...rows],
  },
});

const nest = (inner: typeof INNER, outer: typeof INNER, expiresAt?: Date): AuthzCommand => ({ kind: 'assignment.grant', subject: set(inner), role: outer.type === 'team' ? 'team.member' : 'group.member', scope: outer, ...(expiresAt ? { expiresAt } : {}) });
const hold = (scope: typeof INNER, held: string, where: Assignment['scope'] = GLOBAL): AuthzCommand => ({ kind: 'assignment.grant', subject: set(scope), role: held, scope: where });
const join = (who: Principal, group: typeof INNER): AuthzCommand => ({ kind: 'set.addMember', set: { role: 'group.member', scope: group }, member: { type: who.type, id: who.id } });
const leave = (who: Principal, group: typeof INNER): AuthzCommand => ({ kind: 'set.removeMember', set: { role: 'group.member', scope: group }, member: { type: who.type, id: who.id } });
const nested = (id: string, inner: typeof INNER, outer: typeof INNER): Assignment => ({ id, subject: set(inner), role: 'group.member', scope: outer, tags: [], expiresAt: null, source: 'test' });
const CHAIN = [nest(INNER, MIDDLE), nest(MIDDLE, OUTER)];

describe('DefaultAdminGuard on the RbacModel: a set gives the roles of every set above it', function () {
  this.timeout(30000);
  let session: HarnessSession | undefined;
  let admin: AuthzAdmin;
  let stores: RbacAdminStores;
  const nesting = rbacAdminHarness({ nestedSets: true, register: (host) => void (stores = rbacAdminStores(host)) });
  const flat = rbacAdminHarness();

  before(async () => {
    await nesting.beforeAll?.();
  });

  after(async () => {
    await nesting.afterAll?.();
  });

  afterEach(async () => {
    await session?.dispose();
    session = undefined;
  });

  const code = (results: readonly AuthzCommandResult[]): string => {
    const bad = results.find((r) => !r.ok);
    return bad && !bad.ok ? bad.error.code : 'ok';
  };

  interface Opts {
    readonly rows?: readonly Assignment[];
    readonly nestedSets?: boolean;
    readonly guard?: Guard;
  }

  /** Opens the world and runs `setup` as SYSTEM: a nesting enters the membership closure only through AuthzAdmin. */
  async function open(setup: readonly AuthzCommand[], opts: Opts = {}): Promise<void> {
    await session?.dispose();
    session = await (opts.nestedSets === false ? flat : nesting).setup(worldOf(opts.rows ?? [], opts.guard ?? {}), { id: 'B26', part: 'guard', case: 'nested-sets', title: 'nested sets', facets: ['engine', 'admin', 'rbac', 'ladders', 'links'] });
    admin = session.admin as AuthzAdmin;
    expect(code(await admin.execute(SYSTEM, setup))).to.equal('ok');
  }

  const run = async (actor: Principal, ...commands: AuthzCommand[]): Promise<string> => code(await admin.execute(actor, commands));
  const can = async (who: Principal, permission: 'secret:read' | 'users:update'): Promise<boolean> => (await (session!.authz as unknown as AuthzService).check({ principal: who, permission, resource: GLOBAL })).allowed;

  describe('a grant', () => {
    const holding = [...CHAIN, hold(OUTER, 'auditor')];
    const lapsed = (subject: AssignmentSubject, where: typeof INNER): Assignment => ({ id: 'old', subject, role: 'group.member', scope: where, tags: [], expiresAt: at(-60), source: 'test' });
    const renew: AuthzCommand = { kind: 'assignment.setExpiry', id: 'old', expiresAt: null };

    it('the setup is real: a member of inner holds what outer holds', async () => {
      await open([...holding, join(dave, INNER)]);
      expect(await can(dave, 'secret:read')).to.equal(true);
    });

    const cases: [string, AuthzCommand, Assignment[]?][] = [
      ['set.addMember', join(dave, INNER)],
      ['set.addMember of the actor itself', join(lead, INNER)],
      ['assignment.grant of the set role', { kind: 'assignment.grant', subject: { type: 'user', id: 'dave' }, role: 'group.member', scope: INNER }],
      ['assignment.grant of a role that extends the set role', { kind: 'assignment.grant', subject: { type: 'user', id: 'dave' }, role: 'group.editor', scope: INNER }],
      ['link.create', { kind: 'link.create', scope: INNER, role: 'group.member' }],
      ['a renewed membership', renew, [lapsed({ type: 'user', id: 'dave' }, INNER)]],
      ['a group nested into inner', nest(OTHER, INNER)],
      ['a group nested into outer itself', nest(OTHER, OUTER)],
      ['a renewed nesting', renew, [lapsed(set(OTHER), INNER)]],
    ];
    for (const [name, command, rows] of cases) {
      it(`refuses ${name} below a set that holds a role the actor lacks`, async () => {
        await open(holding, { rows });
        expect(await run(lead, command)).to.equal('escalation');
        await open([...CHAIN, hold(OUTER, 'reader', OTHER)], { rows });
        expect(await run(lead, command)).to.equal('ok');
      });
    }

    it('link.update: a new role and a later expiry', async () => {
      await open(CHAIN);
      const [link] = await admin.execute(SYSTEM, [{ kind: 'link.create', scope: INNER, role: 'reader' }, hold(OUTER, 'auditor')]);
      const id = link.ok ? link.id! : '';
      expect(await run(lead, { kind: 'link.update', id, role: 'group.member' })).to.equal('escalation');
      expect(await run(SYSTEM, { kind: 'link.update', id, role: 'group.member', expiresAt: at(60) })).to.equal('ok');
      expect(await run(lead, { kind: 'link.update', id, expiresAt: at(120) })).to.equal('escalation');
      expect(await run(root, { kind: 'link.update', id, expiresAt: at(120) })).to.equal('ok');
    });

    it('the refusal names the set that holds the role', async () => {
      await open(holding);
      const [r] = await admin.execute(lead, [join(dave, INNER)]);
      const message = r.ok ? '' : r.error.message;
      expect(message).to.match(/may not grant "group\.member" at .*"inner".*: it makes the subject a member of "group\.member" at .*"outer".*, which holds "auditor"/);
    });

    it('ranks a ladder role held above', async () => {
      const team = [assignment('t-gail', gail, 'team.admin', T1), assignment('l-gail', gail, 'group.lead', INNER), assignment('l-gail2', gail, 'group.lead', MIDDLE)];
      await open([nest(INNER, MIDDLE), hold(MIDDLE, 'team.owner', T1)], { rows: team });
      expect(await run(gail, join(dave, INNER))).to.equal('escalation');
      await open([nest(INNER, MIDDLE), hold(MIDDLE, 'team.admin', T1)], { rows: team });
      expect(await run(gail, join(dave, INNER))).to.equal('ok');
    });

    it('allows an actor that covers the role, SYSTEM, a nesting that ended and a deny held above', async () => {
      await open(holding);
      expect(await run(root, join(dave, INNER))).to.equal('ok');
      expect(await run(SYSTEM, join(gail, INNER))).to.equal('ok');
      await open([nest(MIDDLE, OUTER), hold(OUTER, 'auditor')], { rows: [lapsed(set(INNER), MIDDLE)] });
      expect(await run(lead, join(dave, INNER))).to.equal('ok');
      expect(await can(dave, 'secret:read')).to.equal(false);
      await open([...CHAIN, hold(OUTER, 'no-users')]);
      expect(await run(lead, join(dave, INNER))).to.equal('ok');
    });

    it('leaves a cycle to the write handler', async () => {
      await open(CHAIN);
      expect(await run(lead, nest(OUTER, INNER))).to.equal('set_cycle');
    });

    it('without a MembershipStore a nested set gives nothing, and nesting is free', async () => {
      await open([hold(OUTER, 'auditor')], { nestedSets: false });
      expect(await run(lead, nest(INNER, OUTER), join(dave, INNER))).to.equal('ok');
      expect(await can(dave, 'secret:read')).to.equal(false);
    });
  });

  describe('a removal', () => {
    const team = [assignment('t-gail', gail, 'team.admin', T1), assignment('t-tina', tina, 'team.owner', T1), ...[INNER, MIDDLE].flatMap((g) => [assignment(`l-gail-${g.id}`, gail, 'group.lead', g), assignment(`l-tina-${g.id}`, tina, 'group.lead', g)])];

    it('takes the ladder roles held above: the actor must rank at or above them', async () => {
      const removals = [leave(dave, INNER), { kind: 'assignment.revokeWhere', scope: MIDDLE, subject: set(INNER) } as AuthzCommand];
      for (const removal of removals) {
        await open([nest(INNER, MIDDLE), hold(MIDDLE, 'team.owner', T1), join(dave, INNER)], { rows: team });
        expect(await run(gail, removal)).to.equal('escalation');
        expect(await run(tina, removal)).to.equal('ok');
        await open([nest(INNER, MIDDLE), hold(MIDDLE, 'team.admin', T1), join(dave, INNER)], { rows: team });
        expect(await run(gail, removal)).to.equal('ok');
      }
    });

    it('takes the $global roles held above: a manager that is no member must cover them', async () => {
      const removals = [leave(dave, INNER), { kind: 'assignment.revokeWhere', scope: MIDDLE, subject: set(INNER) } as AuthzCommand];
      for (const removal of removals) {
        await open([...CHAIN, hold(OUTER, 'auditor'), join(dave, INNER)]);
        expect(await run(lead, removal)).to.equal('escalation');
        expect(await can(dave, 'secret:read')).to.equal(true);
        expect(await run(root, removal)).to.equal('ok');
        await open([...CHAIN, hold(OUTER, 'reader', OTHER), join(dave, INNER)]);
        expect(await run(lead, removal)).to.equal('ok');
      }
    });

    it('a manager that is a member through the nesting removes others, whatever the outer set holds', async () => {
      await open([...CHAIN, hold(OUTER, 'tagged'), join(dave, INNER), join(lead, INNER)]);
      expect(await run(lead, leave(dave, INNER))).to.equal('ok');
      expect(await run(lead, leave(lead, INNER))).to.equal('ok');
      await open([...CHAIN, hold(OUTER, 'tagged'), join(dave, INNER)]);
      expect(await run(lead, leave(dave, INNER))).to.equal('escalation');
    });

    it('without a MembershipStore only the set itself counts', async () => {
      const rows = [assignment('m-dave', dave, 'group.member', INNER)];
      await open([hold(OUTER, 'auditor'), nest(INNER, OUTER)], { rows, nestedSets: false });
      expect(await run(lead, { kind: 'assignment.revokeWhere', scope: OUTER, subject: set(INNER) }, leave(dave, INNER))).to.equal('ok');
      await open([hold(INNER, 'auditor')], { rows, nestedSets: false });
      expect(await run(lead, leave(dave, INNER))).to.equal('escalation');
    });

    it('an actor whose access comes from a set above does not leave the nested one (self_lockout)', async () => {
      await open([...CHAIN, hold(OUTER, 'root'), join(root2, INNER)]);
      expect(await can(root2, 'users:update')).to.equal(true);
      expect(await run(root2, leave(root2, INNER))).to.equal('self_lockout');
      await open([...CHAIN, hold(OUTER, 'reader', OTHER), join(root2, INNER)], { rows: [assignment('a-root2', root2, 'root', GLOBAL)] });
      expect(await run(root2, leave(root2, INNER))).to.equal('ok');
    });
  });

  describe('a deny', () => {
    it('held above reaches the member: the last holder and the actor itself keep out', async () => {
      await open([...CHAIN, hold(OUTER, 'no-users')], { rows: [assignment('a-gail', gail, 'root', GLOBAL, { expiresAt: at(60) })] });
      expect(await run(lead, join(root, INNER))).to.equal('last_holder');
      expect(await run(root, join(root, INNER))).to.equal('self_lockout');
      expect(await run(lead, join(dave, INNER))).to.equal('ok');
    });

    describe('given to a set', () => {
      const everyone: AuthzCommand = { kind: 'assignment.grant', subject: { type: 'user', id: '*' }, role: 'group.member', scope: INNER };
      const members: [string, AuthzCommand][] = [
        ['a member two levels below', join(root, INNER)],
        ['a member through a wildcard row', everyone],
      ];
      for (const [name, member] of members) {
        it(`reaches ${name}: nesting that set into the denied one is refused`, async () => {
          await open([nest(INNER, MIDDLE), hold(OUTER, 'no-users'), member]);
          expect(await run(lead, nest(MIDDLE, OUTER))).to.equal('last_holder');
          expect(await run(root, nest(MIDDLE, OUTER))).to.equal('self_lockout');
        });

        it(`reaches ${name}: the deny itself is refused`, async () => {
          await open([...CHAIN, member]);
          expect(await run(root, hold(OUTER, 'no-users'))).to.equal('self_lockout');
        });
      }

      it('that no holder is a member of goes through', async () => {
        await open([nest(INNER, MIDDLE), hold(OUTER, 'no-users'), join(dave, INNER), join(root, OTHER)]);
        expect(await run(root, nest(MIDDLE, OUTER))).to.equal('ok');
      });
    });

    it('given to an actor whose access comes from a set above is a self-lockout', async () => {
      const deny: AuthzCommand = { kind: 'assignment.grant', subject: { type: 'user', id: 'root2' }, role: 'no-users', scope: GLOBAL };
      await open([...CHAIN, hold(OUTER, 'root'), join(root2, INNER)]);
      expect(await run(root2, deny)).to.equal('self_lockout');
    });
  });

  describe('nesting rows the membership closure does not hold yet', () => {
    // World rows reach the assignment store only; the next write below them recomputes the closure and makes them count.
    const chain = [nested('n1', INNER, MIDDLE), nested('n2', MIDDLE, OUTER)];

    it('count for a grant', async () => {
      await open([hold(OUTER, 'auditor')], { rows: chain });
      expect(await run(lead, join(lead, INNER))).to.equal('escalation');
      expect(await run(SYSTEM, join(dave, INNER))).to.equal('ok');
      expect(await can(dave, 'secret:read')).to.equal(true);
    });

    it('count for a removal', async () => {
      const gailLeads = [assignment('t-gail', gail, 'team.admin', T1), assignment('l-gail', gail, 'group.lead', INNER)];
      await open([hold(OUTER, 'team.owner', T1)], { rows: [...chain, ...gailLeads, assignment('m-dave', dave, 'group.member', INNER)] });
      expect(await run(gail, leave(dave, INNER))).to.equal('escalation');
    });

    it('count for keepHolders', async () => {
      const guard: Guard = { preventEscalation: false, keepHolders: [{ role: 'team.owner', scopeType: 'team' }] };
      const rows = [...chain, assignment('m-dave', dave, 'group.member', INNER)];
      await open([hold(OUTER, 'team.owner', T1)], { rows, guard });
      expect(await run(lead, leave(dave, INNER))).to.equal('last_holder');
      await open([hold(OUTER, 'team.owner', T1)], { rows: [...rows, assignment('t-tina', tina, 'team.owner', T1)], guard });
      expect(await run(lead, leave(dave, INNER))).to.equal('ok');
    });

    it('a cycle among them stops nobody from breaking it', async () => {
      await open([], { rows: [...chain, nested('n3', OUTER, INNER)] });
      expect(await run(lead, { kind: 'assignment.revoke', id: 'n3' })).to.equal('ok');
    });
  });

  describe('the reads of the assignment rows', () => {
    const readsOf = async (work: () => Promise<unknown>): Promise<number> => {
      let count = 0;
      for (const method of ['find', 'forSubjectKeys'] as const) {
        const original = stores.assignments[method].bind(stores.assignments) as (...args: unknown[]) => unknown;
        Object.assign(stores.assignments, { [method]: (...args: unknown[]) => (count++, original(...args)) });
      }
      await work();
      return count;
    };

    it('do not grow with the sets above', async () => {
      const reads = async (...above: (typeof INNER)[]): Promise<number> => {
        await open(above.map((g) => nest(INNER, g)));
        return readsOf(async () => expect(await run(lead, join(dave, INNER), leave(dave, INNER))).to.equal('ok'));
      };
      expect(await reads(MIDDLE, OUTER, OTHER)).to.equal(await reads(MIDDLE));
    });

    it('do not grow with the memberships one command ends', async () => {
      const reads = async (actor: Principal, ...members: Principal[]): Promise<number> => {
        await open([...CHAIN, hold(OUTER, 'tagged'), join(lead, INNER), ...members.map((m) => join(m, INNER))]);
        return readsOf(async () => expect(await run(actor, { kind: 'assignment.revokeWhere', scope: INNER, role: 'group.member' })).to.equal('ok'));
      };
      const guarded = async (...members: Principal[]) => (await reads(lead, ...members)) - (await reads(SYSTEM, ...members));
      expect(await guarded(dave, gail, tina, root2)).to.equal(await guarded(dave));
    });
  });

  it('preventEscalation: false turns the check off', async () => {
    await open([...CHAIN, hold(OUTER, 'auditor')], { guard: { preventEscalation: false } });
    expect(await run(lead, join(lead, INNER))).to.equal('ok');
  });
});
