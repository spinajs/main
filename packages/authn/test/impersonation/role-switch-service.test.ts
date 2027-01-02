import assert from 'node:assert/strict';
import 'mocha';
import { InvalidOperation, errorClassOf } from '@spinajs/exceptions';
import { FakeRoleSource, fakeHash } from '@spinajs/authn-testing';
import type { ActionHook } from '@spinajs/hooks';
import { RecordingActionHook, refusingHook } from '@spinajs/hooks/testing';

import { AuthnRoleSwitchService, RoleSource, SessionKeys } from '../../src/index.js';
import type { AuthnContext, AuthnFacts, IdentityRef, Session, SessionHandle } from '../../src/index.js';
import { buildCore, useHarnessLog } from '../behaviour/harness.js';
import type { CoreParts } from '../behaviour/harness.js';

const MINUTE = 60 * 1000;
const T0 = new Date('2026-10-03T10:00:00Z');
const ALICE = { login: 'alice@example.test', password: 'Alice-Pass-1234' };
const FACTS: AuthnFacts = { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: T0 };

// By name: the kit's fakes throw the class of the compiled package, the service under test the one of src.
const sessionEnded = (err: unknown): boolean => errorClassOf(err) === 'SessionEnded';

describe('AuthnRoleSwitchService', function () {
  this.timeout(30000);

  useHarnessLog();

  let parts: CoreParts | undefined;

  afterEach(async () => {
    await parts?.dispose();
    parts = undefined;
  });

  const ctx = (minutes = 0): AuthnContext => ({ now: new Date(T0.getTime() + minutes * MINUTE), ip: '192.0.2.10', purpose: 'request' });

  async function boot(hooks: readonly ActionHook[] = []) {
    const roles = new FakeRoleSource();
    parts = await buildCore({}, { hooks, register: (c) => c.register(() => roles).as(RoleSource), raw: { authn: { freshAuth: { maxAgeSeconds: 300 } } } });
    const p = parts;
    const a = p.identities.add({ login: ALICE.login, email: ALICE.login });
    await p.passwords.set(a, fakeHash(ALICE.password));
    await roles.grant(a, [
      { role: 'editor', requirePassword: false },
      { role: 'root', requirePassword: true },
    ]);
    const svc = await p.child.resolve(AuthnRoleSwitchService);
    const issue = async (over: Partial<AuthnFacts> = {}, pending = false): Promise<Session> => stored(p, await p.sessions.issue(a, { ...FACTS, ...over }, pending ? { pending: { steps: ['fake'] } } : undefined));
    return { p, a, roles, svc, issue };
  }

  async function stored(p: CoreParts, h: SessionHandle): Promise<Session> {
    const session = await p.sessions.restore(h.id);
    assert.ok(session);
    return session;
  }

  const verified = (p: CoreParts): number => (p.strategies[0].instance as unknown as { verifyCalls: unknown[] }).verifyCalls.length;

  it('held: every role of the identity, also for a session narrowed to one of them', async () => {
    const { p, svc, issue } = await boot();
    const session = await issue();
    await p.sessions.set(session.handle, SessionKeys.ActiveRole.name, 'editor');
    assert.deepStrictEqual(await svc.held(await stored(p, session.handle)), [
      { role: 'editor', requirePassword: false },
      { role: 'root', requirePassword: true },
    ]);
  });

  it('moves the session to a new id, stores the role and answers the narrowed principal', async () => {
    const { p, a, svc, issue } = await boot();
    const session = await issue();
    const r = await svc.switchTo(session, 'editor', undefined, ctx(60));
    assert.ok(r.ok);
    assert.notStrictEqual(r.session.id, session.handle.id);
    assert.strictEqual(r.principal.id, a.id);
    assert.deepStrictEqual(r.principal.ceiling, { roles: ['editor'] });
    assert.strictEqual(await p.sessions.restore(session.handle.id), null, 'the old id is gone');
    assert.strictEqual((await stored(p, r.session)).activeRole, 'editor');
  });

  it('a role that needs a recent login takes the login or the password, and stays unswitched without', async () => {
    const { p, svc, issue } = await boot();
    const session = await issue();
    assert.deepStrictEqual(await svc.switchTo(session, 'root', undefined, ctx(60)), { ok: false, code: 'fresh_auth_required' });
    assert.deepStrictEqual(await svc.switchTo(session, 'root', 'Wrong-Pass-9876', ctx(60)), { ok: false, code: 'reauth_failed' });
    assert.strictEqual((await stored(p, session.handle)).activeRole, undefined);
    assert.strictEqual(verified(p), 1);
    assert.ok((await svc.switchTo(session, 'root', ALICE.password, ctx(60))).ok);
    assert.ok((await svc.switchTo(await issue(), 'root', undefined, ctx(1))).ok, 'a recent login needs no password');
  });

  it('asks for the password unless the role source says false', async () => {
    const { a, roles, svc, issue } = await boot();
    await roles.grant(a, [{ role: 'editor', requirePassword: undefined as unknown as boolean }]);
    assert.deepStrictEqual(await svc.switchTo(await issue(), 'editor', undefined, ctx(60)), { ok: false, code: 'fresh_auth_required' });
  });

  it('a role the user does not hold never costs a password attempt', async () => {
    const { p, svc, issue } = await boot();
    const session = await issue();
    assert.deepStrictEqual(await svc.switchTo(session, 'owner', 'Wrong-Pass-9876', ctx(60)), { ok: false, code: 'role_not_held' });
    assert.strictEqual(verified(p), 0);
    assert.deepStrictEqual(p.events.all(), []);
    assert.ok(await p.sessions.restore(session.handle.id));
  });

  it('refuses a pending session and an impersonation before it reads the roles', async () => {
    const { p, a, svc, issue } = await boot();
    const calls = p.principals.calls.length;
    assert.deepStrictEqual(await svc.switchTo(await issue({}, true), 'editor', undefined, ctx()), { ok: false, code: 'session_required' });
    const admin: IdentityRef = { type: 'user', id: 'admin' };
    const imp = await stored(p, await p.sessions.issue(a, { ...FACTS, impersonator: admin }));
    assert.deepStrictEqual(await svc.switchTo(imp, 'editor', undefined, ctx()), { ok: false, code: 'impersonating' });
    assert.strictEqual(p.principals.calls.length, calls);
  });

  it('a refusing hook keeps the session id and the role, and is audited as role.switch', async () => {
    const { p, a, svc, issue } = await boot([refusingHook('authn.role.switch', 'kit-no-switch')]);
    const session = await issue();
    assert.deepStrictEqual(await svc.switchTo(session, 'editor', undefined, ctx()), { ok: false, code: 'action_refused', hook: 'kit-no-switch' });
    assert.strictEqual((await stored(p, session.handle)).activeRole, undefined);
    const [event, ...more] = p.events.all();
    assert.deepStrictEqual(more, []);
    assert.deepStrictEqual([event.type, event.outcome, event.reason, event.session], ['role.switch', 'failure', 'hook:kit-no-switch', session.facts.sessionHandle]);
    assert.deepStrictEqual(event.identity, a);
  });

  it('runs the hooks once, on the session, the role and the context, and shows them the principal', async () => {
    const recorder = new RecordingActionHook(['authn.role.switch']);
    const { svc, issue } = await boot([recorder]);
    const r = await svc.switchTo(await issue(), 'editor', undefined, ctx());
    assert.ok(r.ok);
    assert.deepStrictEqual(
      recorder.calls.map((c) => c.phase),
      ['before', 'after'],
    );
    assert.deepStrictEqual(Object.keys(recorder.calls[0].input as object).sort(), ['ctx', 'role', 'session']);
    assert.ok(!JSON.stringify(recorder.calls[1]).includes(r.session.id), 'no hook sees the new session id');
  });

  it('throws SessionEnded when the session ended meanwhile', async () => {
    const { p, svc, issue } = await boot();
    const session = await issue();
    await p.sessions.revoke(session.handle);
    await assert.rejects(svc.switchTo(session, 'editor', undefined, ctx()), sessionEnded);
  });

  it('rejects with the InvalidOperation of a role source or a principal factory, which says nothing about the session', async () => {
    const { p, roles, svc, issue } = await boot();
    const fault = new InvalidOperation('not configured');
    const session = await issue();
    const principalOf = p.principals.principalOf.bind(p.principals);
    p.principals.principalOf = async (id, facts, extra) => {
      if (extra?.ceiling) throw fault;
      return principalOf(id, facts, extra);
    };
    await assert.rejects(svc.switchTo(session, 'editor', undefined, ctx()), (e) => e === fault);

    const other = await issue();
    roles.rolesOf = async () => {
      throw fault;
    };
    await assert.rejects(svc.switchTo(other, 'editor', undefined, ctx()), (e) => e === fault);
    assert.ok(await p.sessions.restore(other.handle.id));
  });
});
