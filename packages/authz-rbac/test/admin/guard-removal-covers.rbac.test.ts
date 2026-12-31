import * as chai from 'chai';
import 'mocha';
import { fixtureDsl, userPrincipal } from '@spinajs/authz-testing';
import type { HarnessSession, World } from '@spinajs/authz-testing';

import { GLOBAL, SYSTEM } from '@spinajs/authz';
import type { AuthzAdmin, AuthzCommand, Principal } from '@spinajs/authz';

import type { Assignment } from '../../src/index.js';
import { rbacAdminHarness } from './rbac-admin-harness.js';

const expect = chai.expect;
const { ref, role, assignment } = fixtureDsl;

const NOW = new Date('2026-10-03T00:00:00.000Z');
const SOON = new Date(NOW.getTime() + 60_000);
const T1 = ref('team', 't1');
const G1 = ref('group', 'g1');
const O1 = ref('org', 'o1');

const people = Object.fromEntries(['root', 'root2', 'admin', 'admin2', 'clerk', 'lead', 'dave'].map((id) => [id, userPrincipal(id)]));
const { root, root2, admin, admin2, clerk, lead, dave } = people;

const setRow = (id: string, set: { role: string; scope: Assignment['scope'] }, held: string): Assignment => ({ id, subject: { set }, role: held, scope: GLOBAL, tags: [], expiresAt: null, source: 'test' });

const worldOf = (rows: readonly Assignment[]): World => ({
  now: NOW,
  permissions: [{ name: 'users:update' }, { name: 'secret:read' }, { name: 'note:read' }, { name: 'invoice:approve', types: ['org'] }, { name: 'authz:assignments.manage', types: ['org', 'team', 'group'] }],
  principals: people,
  scopes: [{ nodes: [{ ref: O1 }] }, { nodes: [{ ref: T1 }] }, { nodes: [{ ref: G1 }] }],
  combine: fixtureDsl.combine('deny-overrides', 'rbac'),
  rbac: {
    ladders: [
      { name: 'team', roles: ['team.member', 'team.admin'] },
      { name: 'org', roles: ['org.member', 'org.admin'] },
    ],
    roles: [role('root', ['users:update', 'secret:read', 'authz:assignments.manage']), role('admin', ['users:update', 'authz:assignments.manage']), role('clerk', ['authz:assignments.manage']), role('auditor', ['secret:read']), role('tagged', [{ permission: 'note:read', requiresTag: 'mfa' }]), role('invoice.approver', ['invoice:approve'], { scopeTypes: ['org'] }), role('org.member', [], { ladder: 'org', scopeTypes: ['org'] }), role('org.admin', ['authz:assignments.manage'], { ladder: 'org', scopeTypes: ['org'] }), role('team.member', [], { subjectSet: true, ladder: 'team', scopeTypes: ['team'] }), role('team.admin', ['authz:assignments.manage'], { ladder: 'team', extends: ['team.member'], scopeTypes: ['team'] }), role('group.member', [], { subjectSet: true, scopeTypes: ['group'] }), role('group.manager', ['authz:assignments.manage'], { scopeTypes: ['group'] })],
    assignments: [assignment('a-root', root, 'root', GLOBAL), assignment('a-root2', root2, 'root', GLOBAL), assignment('a-admin', admin, 'admin', GLOBAL), assignment('a-admin2', admin2, 'admin', GLOBAL), assignment('a-clerk', clerk, 'clerk', GLOBAL), ...rows],
  },
});

const revoke = (id: string): AuthzCommand => ({ kind: 'assignment.revoke', id });
const ROOT2 = { type: 'user', id: 'root2' };
const TEAM = { role: 'team.member', scope: T1 };
const GROUP = { role: 'group.member', scope: G1 };

describe('DefaultAdminGuard on the RbacModel: a $global role on no ladder is taken away by an actor that covers it', function () {
  this.timeout(30000);
  const harness = rbacAdminHarness();
  let session: HarnessSession | undefined;

  before(async () => {
    await harness.beforeAll?.();
  });

  after(async () => {
    await harness.afterAll?.();
  });

  afterEach(async () => {
    await session?.dispose();
    session = undefined;
  });

  const run = async (actor: Principal, command: AuthzCommand, rows: readonly Assignment[] = []): Promise<string> => {
    session = await harness.setup(worldOf(rows), { id: 'B26', part: 'guard', case: 'removal-covers', title: 'removal covers', facets: ['engine', 'admin', 'rbac', 'ladders'] });
    const [result] = await (session.admin as AuthzAdmin).execute(actor, [command]);
    return result.ok ? 'ok' : result.error.code;
  };

  const refused: [string, Principal, AuthzCommand, Assignment[]?][] = [
    ['revoke by id', admin, revoke('a-root2')],
    ['revokeWhere by role', admin, { kind: 'assignment.revokeWhere', scope: GLOBAL, subject: ROOT2, role: 'root' }],
    ['revokeWhere by subject', admin, { kind: 'assignment.revokeWhere', scope: GLOBAL, subject: ROOT2 }],
    ['an earlier expiry', admin, { kind: 'assignment.setExpiry', id: 'a-root2', expiresAt: SOON }],
    ['a tag the grant needs', admin, { kind: 'assignment.removeTags', id: 't-dave', tags: ['mfa'] }, [assignment('t-dave', dave, 'tagged', GLOBAL, { tags: ['mfa'] })]],
    ['a role below the privileged ones', admin, revoke('x-dave'), [assignment('x-dave', dave, 'auditor', GLOBAL)]],
    ['a row whose expiry cannot be read', admin, revoke('n-dave'), [assignment('n-dave', dave, 'root', GLOBAL, { expiresAt: new Date(NaN) })]],
    ['a role held by a team', admin, revoke('s-team'), [setRow('s-team', TEAM, 'root')]],
    ['a member of a group that holds the role, by a manager who is no member', lead, revoke('m-dave'), [setRow('s-group', GROUP, 'auditor'), assignment('g-lead', lead, 'group.manager', G1), assignment('m-dave', dave, 'group.member', G1)]],
  ];
  for (const [name, actor, command, rows] of refused) {
    it(`refuses ${name}`, async () => {
      expect(await run(actor, command, rows)).to.equal('escalation');
    });
  }

  const allowed: [string, Principal, AuthzCommand, Assignment[]?][] = [
    ['a peer who covers the role', root, revoke('a-root2')],
    ['an admin taking admin from another admin', admin, revoke('a-admin2')],
    ['SYSTEM', SYSTEM, revoke('a-root2')],
    ['an actor dropping its own role', admin, revoke('x-admin'), [assignment('x-admin', admin, 'auditor', GLOBAL)]],
    ['an expired row', clerk, revoke('e-dave'), [assignment('e-dave', dave, 'root', GLOBAL, { expiresAt: new Date(NOW.getTime() - 1000) })]],
    ['a role no store defines', clerk, revoke('z-dave'), [assignment('z-dave', dave, 'ghost', GLOBAL)]],
    ['an org admin removing a member whose org role it does not cover', lead, { kind: 'assignment.revokeWhere', scope: O1, subject: { type: 'user', id: 'dave' } }, [assignment('o-lead', lead, 'org.admin', O1), assignment('o-dave', dave, 'org.member', O1), assignment('i-dave', dave, 'invoice.approver', O1)]],
    ['a team admin, a member itself, removing a member of a team that holds a role', lead, revoke('m-dave'), [setRow('s-team', TEAM, 'tagged'), assignment('t-lead', lead, 'team.admin', T1), assignment('m-dave', dave, 'team.member', T1)]],
    ['a manager who is a member through a user:* row removing a member', lead, revoke('m-dave'), [setRow('s-group', GROUP, 'tagged'), assignment('g-lead', lead, 'group.manager', G1), assignment('m-all', { type: 'user', id: '*' }, 'group.member', G1), assignment('m-dave', dave, 'group.member', G1)]],
    ['an actor leaving a team that holds a role', lead, revoke('t-lead'), [setRow('s-team', TEAM, 'tagged'), assignment('t-lead', lead, 'team.admin', T1)]],
  ];
  for (const [name, actor, command, rows] of allowed) {
    it(`allows ${name}`, async () => {
      expect(await run(actor, command, rows)).to.equal('ok');
    });
  }
});
