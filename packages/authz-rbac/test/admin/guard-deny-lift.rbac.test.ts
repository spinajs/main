import * as chai from 'chai';
import 'mocha';
import { fixtureDsl, userPrincipal } from '@spinajs/authz-testing';
import type { HarnessSession, World } from '@spinajs/authz-testing';

import { GLOBAL } from '@spinajs/authz';
import type { AuthzAdmin, AuthzCommand, Principal } from '@spinajs/authz';

import type { Assignment } from '../../src/index.js';
import { rbacAdminHarness } from './rbac-admin-harness.js';

const expect = chai.expect;
const { ref, role, assignment } = fixtureDsl;

const NOW = new Date('2026-10-03T00:00:00.000Z');
const SOON = new Date(NOW.getTime() + 60_000);
const LATER = new Date(NOW.getTime() + 120_000);
const T1 = ref('team', 't1');

const people = Object.fromEntries(['root', 'root2', 'clerk', 'lead', 'dave'].map((id) => [id, userPrincipal(id)]));
const { root, root2, clerk, lead, dave } = people;
const noSecret = { ...role('no-secret', ['secret:read']), deny: true } as ReturnType<typeof role>;

const worldOf = (rows: readonly Assignment[]): World => ({
  now: NOW,
  permissions: [{ name: 'users:update' }, { name: 'secret:read', types: ['team'] }, { name: 'authz:assignments.manage', types: ['team'] }],
  principals: people,
  scopes: [{ nodes: [{ ref: T1 }] }],
  combine: fixtureDsl.combine('deny-overrides', 'rbac'),
  rbac: {
    ladders: [{ name: 'team', roles: ['team.member', 'team.admin'] }],
    roles: [role('root', ['users:update', 'secret:read', 'authz:assignments.manage']), role('clerk', ['authz:assignments.manage']), noSecret, role('team.member', [], { subjectSet: true, ladder: 'team', scopeTypes: ['team'] }), role('team.admin', ['authz:assignments.manage'], { ladder: 'team', extends: ['team.member'], scopeTypes: ['team'] })],
    assignments: [assignment('a-root', root, 'root', GLOBAL), assignment('a-root2', root2, 'root', GLOBAL), assignment('a-clerk', clerk, 'clerk', GLOBAL), ...rows],
  },
});

const deny = (who: Principal, expiresAt?: Date): AuthzCommand => ({ kind: 'assignment.grant', subject: { type: who.type, id: who.id }, role: 'no-secret', scope: GLOBAL, ...(expiresAt ? { expiresAt } : {}) });
const revoke = (id: string): AuthzCommand => ({ kind: 'assignment.revoke', id });

describe('DefaultAdminGuard on the RbacModel: a $global deny is lifted by an actor that holds what it denies', function () {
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

  const run = async (actor: Principal, command: AuthzCommand, rows: readonly Assignment[]): Promise<string> => {
    session = await harness.setup(worldOf(rows), { id: 'B26', part: 'guard', case: 'deny-lift', title: 'deny lift', facets: ['engine', 'admin', 'rbac', 'ladders'] });
    const [result] = await (session.admin as AuthzAdmin).execute(actor, [command]);
    return result.ok ? 'ok' : result.error.code;
  };

  const denied = (who: Principal, at: Assignment['scope'] = GLOBAL, expiresAt: Date | null = null) => assignment('d', who, 'no-secret', at, { expiresAt });
  const teamDenied: Assignment = { id: 'd', subject: { set: { role: 'team.member', scope: T1 } }, role: 'no-secret', scope: GLOBAL, tags: [], expiresAt: null, source: 'test' };

  const cases: [string, string, Principal, AuthzCommand, Assignment[]][] = [
    ['refuses the denied account lifting its own deny', 'escalation', root, revoke('d'), [denied(root)]],
    ['refuses the denied account shortening its own deny', 'escalation', root, { kind: 'assignment.setExpiry', id: 'd', expiresAt: SOON }, [denied(root)]],
    ['refuses an actor that does not hold what the deny takes', 'escalation', clerk, revoke('d'), [denied(dave)]],
    ['refuses the same through revokeWhere', 'escalation', root, { kind: 'assignment.revokeWhere', subject: root, role: 'no-secret', scope: GLOBAL }, [denied(root)]],
    ['refuses lifting a deny held by a team', 'escalation', clerk, revoke('d'), [teamDenied]],
    ['refuses granting the deny again until earlier', 'escalation', clerk, deny(dave, SOON), [denied(dave, GLOBAL, LATER)]],
    ['allows an actor that holds it', 'ok', root2, revoke('d'), [denied(root)]],
    ['allows prolonging a deny', 'ok', clerk, { kind: 'assignment.setExpiry', id: 'd', expiresAt: LATER }, [denied(dave, GLOBAL, SOON)]],
    ['allows granting the deny again until later', 'ok', clerk, deny(dave, LATER), [denied(dave, GLOBAL, SOON)]],
    ['allows granting the deny again for good', 'ok', clerk, deny(dave), [denied(dave, GLOBAL, SOON)]],
    ['allows a deny below $global to be lifted by who manages the scope', 'ok', lead, revoke('d'), [assignment('t-lead', lead, 'team.admin', T1), denied(dave, T1)]],
    ['allows a team admin removing a member of a team that holds a deny', 'ok', lead, revoke('m-dave'), [teamDenied, assignment('t-lead', lead, 'team.admin', T1), assignment('m-dave', dave, 'team.member', T1)]],
  ];
  for (const [name, expected, actor, command, rows] of cases) {
    it(name, async () => {
      expect(await run(actor, command, rows)).to.equal(expected);
    });
  }
});
