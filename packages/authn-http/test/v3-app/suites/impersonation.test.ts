import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { randomUUID } from 'node:crypto';
import { DI } from '@spinajs/di';
import { SessionIssuer } from '@spinajs/authn/contracts';
import type { SessionHandle } from '@spinajs/authn/contracts';
import { FakeClock } from '@spinajs/authn-testing';
import { isNonEmptyString } from '@spinajs/util';

import { AUTHN_FAILURE_BODY } from '../../../src/v3/index.js';
import { AUTHN_PROBE_PATH } from '../../v3/probe.js';
import { Client, V3AppResponseExtension, events, guard, identities, loggedIn, loggedInAal2, read, resetRecorders, roles, rowsOf, seedUser, sessionSetCookie, startApp, step, stopApp, throttle, tokens } from '../app.js';
import type { KitUser } from '../app.js';

const probe = async (c: Client) => (await c.get(`/${AUTHN_PROBE_PATH}`)).body;

/** Just past authn.freshAuth.maxAgeSeconds. */
const STALE_MS = 301_000;

const reauthAttempts = () => throttle.attempts.filter((a) => a.flow === 'reauth');

describe('impersonation', function () {
  this.timeout(60000);

  before(() => startApp());
  after(stopApp);

  beforeEach(async () => {
    resetRecorders();
    await guard.allowAll();
  });

  it('A20 start: a new session for the target with authn.impersonator, the old one ends, the impersonation extensions answer', async () => {
    const admin = await seedUser();
    const target = await seedUser();
    const c = await loggedInAal2(admin);
    const before = c.cookie!;
    resetRecorders();
    const res = await c.post('/auth/impersonate', { target: target.ref.id }, { 'User-Agent': 'v3-app-admin' });
    expect(res.status, JSON.stringify(res.body)).to.eq(200);
    expect(c.cookie).to.not.eq(before);
    expect(res.body).to.have.deep.property('Identity', { type: 'user', id: target.ref.id });
    expect(res.body).to.have.deep.nested.property('Authn.impersonator', { type: 'user', id: admin.ref.id });
    expect(res.body).to.have.property('Access').that.includes({ kind: 'impersonation', id: target.ref.id });
    expect(V3AppResponseExtension.calls.map((x) => x.kind)).to.deep.eq(['impersonation']);
    expect((await new Client(before).get('/auth')).status, 'the admin session ended').to.eq(401);

    const p = await probe(c);
    expect(p).to.have.nested.property('principal.id', target.ref.id);
    expect(p).to.have.deep.nested.property('principal.authn.impersonator', { type: 'user', id: admin.ref.id });
    const row = rowsOf(await (await loggedIn(target)).get('/user/sessions')).find((s) => !s.Current);
    expect(row, 'the target sees the impersonation session with the stamped client').to.include({ UserAgent: 'v3-app-admin' });
    expect(row).to.have.property('Ip').that.is.a('string');
  });

  it('GET /auth/impersonate: the state from authn.impersonator', async () => {
    const admin = await seedUser();
    const target = await seedUser();
    const c = await loggedInAal2(admin);
    expect((await c.get('/auth/impersonate')).body).to.deep.eq({ Active: false });
    await c.post('/auth/impersonate', { target: target.ref.id });
    const res = await c.get('/auth/impersonate');
    expect(res.status).to.eq(200);
    expect(res.body).to.include({ Active: true });
    expect(res.body).to.have.deep.property('Impersonator', { type: 'user', id: admin.ref.id });
    expect(res.body).to.have.deep.property('Target', { type: 'user', id: target.ref.id });
    expect(Date.parse(read(res.body, isNonEmptyString, 'StartedAt'))).to.be.closeTo(Date.now(), 60_000);
  });

  it('DELETE /auth/impersonate: a new session for the impersonator, the impersonation one ends', async () => {
    const admin = await seedUser();
    const target = await seedUser();
    const c = await loggedInAal2(admin);
    await c.post('/auth/impersonate', { target: target.ref.id });
    const impersonating = c.cookie!;
    const res = await c.del('/auth/impersonate');
    expect(res.status, JSON.stringify(res.body)).to.eq(200);
    expect(c.cookie).to.not.eq(impersonating);
    expect(res.body).to.have.deep.property('Identity', { type: 'user', id: admin.ref.id });
    expect(res.body).to.have.property('Authn').that.does.not.have.property('impersonator');
    const p = await probe(c);
    expect(p).to.have.nested.property('principal.id', admin.ref.id);
    expect(p).to.have.nested.property('principal.authn').that.does.not.have.property('impersonator');
    expect((await new Client(impersonating).get('/auth')).status).to.eq(401);
  });

  it('DELETE without an impersonation is 400 not_impersonating and leaves the session alone', async () => {
    const c = await loggedIn(await seedUser());
    const before = c.cookie;
    const res = await c.del('/auth/impersonate');
    expect(res.status).to.eq(400);
    expect(res.body).to.have.property('error', 'not_impersonating');
    expect(sessionSetCookie(res)).to.eq(undefined);
    expect(c.cookie).to.eq(before);
    expect((await c.get('/auth')).status).to.eq(200);
  });

  it('SR-06 a banned impersonator: the next request, a stop included, finds the impersonation ended', async () => {
    const admin = await seedUser();
    const target = await seedUser();
    const c = await loggedInAal2(admin);
    await c.post('/auth/impersonate', { target: target.ref.id });
    const impersonating = c.cookie!;
    identities.setStatus(admin.ref, { banned: true });
    try {
      const res = await c.del('/auth/impersonate');
      expect(res.status).to.eq(401);
      expect((await new Client(impersonating).get('/auth')).status).to.eq(401);
      identities.setStatus(admin.ref, { banned: false });
      expect((await new Client(impersonating).get(`/${AUTHN_PROBE_PATH}`)).body, 'the session is gone, not only refused').to.have.property('principal', null);
    } finally {
      identities.setStatus(admin.ref, { banned: false });
    }
  });

  it('the guard decides: a refusal is 403 impersonation_refused and the admin session survives', async () => {
    const admin = await seedUser();
    const target = await seedUser();
    const c = await loggedInAal2(admin);
    const before = c.cookie;
    for (const code of ['forbidden', 'protected_role', 'escalation'] as const) {
      await guard.deny(code);
      const res = await c.post('/auth/impersonate', { target: target.ref.id });
      expect(res.status, code).to.eq(403);
      expect(res.body, code).to.have.property('error', 'impersonation_refused');
    }
    expect(c.cookie).to.eq(before);
    expect((await c.get('/auth')).status).to.eq(200);
  });

  it('impersonating yourself, an unknown or a banned target is refused 403; a target that is not an id is 400', async () => {
    const admin = await seedUser();
    const banned = await seedUser({ status: { banned: true } });
    const c = await loggedInAal2(admin);
    expect((await c.post('/auth/impersonate', { target: admin.ref.id })).status).to.eq(403);
    expect((await c.post('/auth/impersonate', { target: randomUUID() })).status).to.eq(403);
    expect((await c.post('/auth/impersonate', { target: banned.ref.id })).status).to.eq(403);
    for (const target of [undefined, '', 42, ['x'], { type: 'user' }, 't'.repeat(257)]) {
      expect((await c.post('/auth/impersonate', { target })).status, JSON.stringify(target)).to.eq(400);
    }
  });

  it('takes the target as { type, id }', async () => {
    const admin = await seedUser();
    const c = await loggedInAal2(admin);
    const t1 = await seedUser();
    expect((await c.post('/auth/impersonate', { target: { type: 'user', id: t1.ref.id } })).status).to.eq(200);
  });

  it('requireMfa: an aal1 session is refused although no step is required of it', async () => {
    const admin = await seedUser();
    const target = await seedUser();
    const c = await loggedIn(admin);
    const res = await c.post('/auth/impersonate', { target: target.ref.id });
    expect(res.status).to.eq(403);
    expect(res.body).to.have.property('error', 'impersonation_refused');
  });

  describe('fresh auth (A13, SR-20)', () => {
    const clock = new FakeClock();

    beforeEach(() => {
      clock.set(new Date());
      clock.install();
    });
    afterEach(() => clock.uninstall());

    it('a stale session without a password is refused 403 fresh_auth_required and verifies nothing', async () => {
      const admin = await seedUser();
      const target = await seedUser();
      const c = await loggedInAal2(admin);
      resetRecorders();
      clock.advance(STALE_MS);
      const res = await c.post('/auth/impersonate', { target: target.ref.id });
      expect(res.status).to.eq(403);
      expect(res.body).to.have.property('error', 'fresh_auth_required');
      expect(reauthAttempts()).to.have.length(0);
    });

    it('a stale session starts with the right password', async () => {
      const admin = await seedUser();
      const target = await seedUser();
      const c = await loggedInAal2(admin);
      clock.advance(STALE_MS);
      const res = await c.post('/auth/impersonate', { target: target.ref.id, password: admin.password });
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
      expect(reauthAttempts(), 'the route, then the service under requirePassword').to.have.length(2);
      expect(reauthAttempts().every((a) => a.ctx.purpose === 'reauth')).to.eq(true);
    });

    it('the whole request has one time: a gate lets the second check of the password through, and the audit keeps the order', async () => {
      const admin = await seedUser();
      const target = await seedUser();
      const c = await loggedInAal2(admin);
      resetRecorders();
      // Every read of the clock is later than the one before.
      let time = Date.now() + STALE_MS;
      clock.uninstall();
      const running = sinon.useFakeTimers({ now: time, toFake: ['Date'] });
      Object.defineProperty(running, 'now', { get: () => (time += 10) });
      // As the gates of DbAuthnThrottle, which refuse until the time of the attempt before.
      let allowedAt = 0;
      const gate = sinon.stub(throttle, 'attempt').callsFake(async (_keys, _flow, ctx) => {
        if (ctx.now.getTime() < allowedAt) return { allowed: false, retryAfterSeconds: 1 };
        allowedAt = ctx.now.getTime();
        return { allowed: true };
      });
      try {
        const res = await c.post('/auth/impersonate', { target: target.ref.id, password: admin.password });
        expect(res.status, JSON.stringify(res.body)).to.eq(200);
        expect(gate.callCount, 'the route, then the service').to.eq(2);
      } finally {
        gate.restore();
        running.restore();
      }
      const at = (type: string) => events.ofType(type as 'reauth').map((e) => e.at.getTime());
      expect(at('reauth')).to.have.length(2);
      expect(at('impersonation.start')).to.have.length(1);
      expect(Math.max(...at('reauth'))).to.be.at.most(at('impersonation.start')[0]);
    });

    it('a wrong password answers the login failure body with no Retry-After, counted once in the reauth flow', async () => {
      const admin = await seedUser();
      const target = await seedUser();
      const c = await loggedInAal2(admin);
      const before = c.cookie;
      resetRecorders();
      clock.advance(STALE_MS);
      const res = await c.post('/auth/impersonate', { target: target.ref.id, password: 'Wrong-Pass-9876' });
      expect(res.status).to.eq(401);
      expect(res.body).to.deep.eq(AUTHN_FAILURE_BODY);
      expect(res.headers['retry-after']).to.eq(undefined);
      expect(reauthAttempts()).to.have.length(1);
      expect(guard.calls.filter((x) => x.target.id === target.ref.id)).to.have.length(0);
      expect(c.cookie, 'the session is unchanged').to.eq(before);
      expect(await probe(c)).to.have.nested.property('principal.id', admin.ref.id);
    });

    it("another account's password never counts", async () => {
      const admin = await seedUser();
      const target = await seedUser();
      const c = await loggedInAal2(admin);
      clock.advance(STALE_MS);
      const res = await c.post('/auth/impersonate', { target: target.ref.id, password: target.password });
      expect(res.status).to.eq(401);
    });
  });

  it('SR-07 pending session cannot impersonate', async () => {
    const admin = await seedUser();
    const target = await seedUser();
    step.enrol(admin.ref);
    const c = new Client();
    await c.post('/auth/login', { login: admin.login, password: admin.password });
    const calls = guard.calls.length;
    const res = await c.post('/auth/impersonate', { target: target.ref.id, password: admin.password });
    expect(res.status).to.eq(401);
    expect(guard.calls.length).to.eq(calls);
    expect(await probe(c)).to.have.property('principal', null);
  });

  it('a per-request credential cannot impersonate: 403 session_required, after the 400 of a refused body', async () => {
    const admin = await seedUser();
    const target = await seedUser();
    const token = `spt_${randomUUID()}`;
    tokens.set(token, admin.ref);
    const res = await new Client().post('/auth/impersonate', { target: target.ref.id }, { Authorization: `Bearer ${token}` });
    expect(res.status).to.eq(403);
    expect(res.body).to.have.property('error', 'session_required');
    const refusedBody = await new Client().post('/auth/impersonate', { target: 7 }, { Authorization: `Bearer ${token}` });
    expect(refusedBody.status).to.eq(400);
    expect(refusedBody.body).to.deep.include({ error: 'invalid_target' });
    const unknownField = await new Client().post('/auth/impersonate', { target: target.ref.id, targetRef: 'x' }, { Authorization: `Bearer ${token}` });
    expect([unknownField.status, (unknownField.body as { error?: unknown }).error]).to.deep.eq([400, 'invalid_field']);
  });

  it('A20 logout during impersonation ends it', async () => {
    const admin = await seedUser();
    const target = await seedUser();
    const c = await loggedInAal2(admin);
    await c.post('/auth/impersonate', { target: target.ref.id });
    const impersonating = c.cookie!;
    resetRecorders();
    expect((await c.post('/auth/logout')).status).to.eq(200);
    expect(await probe(new Client(impersonating))).to.have.property('principal', null);
    const actor = { type: 'user', id: admin.ref.id };
    const [logout] = events.ofType('logout');
    expect(logout).to.include({ outcome: 'success', reason: 'logout' });
    expect(logout.identity).to.deep.eq(target.ref);
    expect(logout.actor).to.deep.eq(actor);
    const [end, ...more] = events.ofType('impersonation.end');
    expect(more).to.deep.eq([]);
    expect(end).to.include({ outcome: 'success', reason: 'logout', session: logout.session });
    expect(end.identity).to.deep.eq(target.ref);
    expect(end.actor).to.deep.eq(actor);
  });

  it('a stop whose new session yields no principal ends that session too', async () => {
    const admin = await seedUser();
    const target = await seedUser();
    const c = await loggedInAal2(admin);
    await c.post('/auth/impersonate', { target: target.ref.id });
    const { AuthnImpersonationService, SessionPrincipals } = await import('@spinajs/authn');
    const service = await DI.resolve(AuthnImpersonationService);
    const principals = await DI.resolve(SessionPrincipals);
    let back: SessionHandle | null = null;
    const stop = sinon.stub(service, 'stop').callsFake(async (h, ctx) => (back = await stop.wrappedMethod.call(service, h, ctx)));
    const principalOf = sinon.stub(principals, 'principalOf').callsFake(async (h, ctx) => (back && ('handle' in h ? h.handle.id : h.id) === back.id ? null : principalOf.wrappedMethod.call(principals, h, ctx)));
    try {
      const res = await c.del('/auth/impersonate');
      expect(res.status).to.eq(200);
      expect(res.body).to.deep.eq({ Active: false });
      expect(sessionSetCookie(res)?.value).to.eq('');
    } finally {
      stop.restore();
      principalOf.restore();
    }
    expect(back, 'stop issued a session').to.not.eq(null);
    expect(await (await DI.resolve<SessionIssuer>(SessionIssuer)).restore(back!.id), 'no live orphan').to.eq(null);
  });

  it('a nested start while impersonating is refused', async () => {
    const admin = await seedUser();
    const t1 = await seedUser();
    const t2 = await seedUser();
    const c = await loggedInAal2(admin);
    await c.post('/auth/impersonate', { target: t1.ref.id });
    const res = await c.post('/auth/impersonate', { target: t2.ref.id });
    expect(res.status).to.eq(403);
    expect(await probe(c)).to.have.nested.property('principal.id', t1.ref.id);
  });

  describe('D14 an actor narrowed by a role switch', () => {
    /** An aal2 admin who holds root and switched to editor. */
    async function switchedAdmin(): Promise<{ admin: KitUser; c: Client }> {
      const admin = await seedUser();
      await roles.grant(admin.ref, [
        { role: 'editor', requirePassword: false },
        { role: 'root', requirePassword: true },
      ]);
      const c = await loggedInAal2(admin);
      const res = await c.post('/auth/active-role', { role: 'editor' });
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
      return { admin, c };
    }

    it('is judged restricted at start and on later requests, the target is not narrowed, and stop keeps the switch', async () => {
      const { admin, c } = await switchedAdmin();
      const target = await seedUser();
      const res = await c.post('/auth/impersonate', { target: target.ref.id });
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
      const asked = () => guard.calls.filter((x) => x.target.id === target.ref.id);
      const [start] = asked();
      expect(start.actor.id).to.eq(admin.ref.id);
      expect(start.actor.ceiling).to.deep.eq({ roles: ['editor'] });
      expect(start.actor.authn?.sessionHandle).to.be.a('string').and.not.eq('');

      const p = await probe(c);
      expect(p).to.have.nested.property('principal.id', target.ref.id);
      expect(p, 'the target carries no role switch').to.have.property('principal').that.does.not.have.property('ceiling');
      const later = asked().slice(1);
      expect(later.length, 'the guard is asked again on a later request').to.be.greaterThan(0);
      for (const call of later) expect(call.actor.ceiling).to.deep.eq({ roles: ['editor'] });

      const stop = await c.del('/auth/impersonate');
      expect(stop.status, JSON.stringify(stop.body)).to.eq(200);
      expect(stop.body, 'the stop answer shows the restored switch').to.have.deep.nested.property('Access.roles', ['editor']);
      expect((await c.get('/auth')).body, 'whoami agrees').to.have.deep.nested.property('Access.roles', ['editor']);
      expect((await c.get('/auth/active-role')).body).to.have.property('ActiveRole', 'editor');
      const back = await probe(c);
      expect(back).to.have.nested.property('principal.id', admin.ref.id);
      expect(back).to.have.deep.nested.property('principal.ceiling', { roles: ['editor'] });
    });

    it('a guard that refuses the narrowed actor refuses the start 403; the switch stays', async () => {
      const { c } = await switchedAdmin();
      const target = await seedUser();
      const allowed = sinon.stub(guard, 'allowed').callsFake(async (actor, t) => (actor.ceiling ? { ok: false, code: 'escalation' } : allowed.wrappedMethod.call(guard, actor, t)));
      try {
        const res = await c.post('/auth/impersonate', { target: target.ref.id });
        expect(res.status).to.eq(403);
        expect(res.body).to.have.property('error', 'impersonation_refused');
      } finally {
        allowed.restore();
      }
      expect(await probe(c)).to.have.deep.nested.property('principal.ceiling', { roles: ['editor'] });
    });
  });
});

describe('impersonation with authn.impersonation.requirePassword false', function () {
  this.timeout(60000);

  const clock = new FakeClock();

  before(() => startApp({ config: { 'authn.impersonation.requirePassword': false } }));
  after(stopApp);

  beforeEach(async () => {
    resetRecorders();
    await guard.allowAll();
    clock.set(new Date());
    clock.install();
  });
  afterEach(() => clock.uninstall());

  it('the route still needs fresh auth (design §22.11: FreshAuth on start); only the service skips its own check', async () => {
    const admin = await seedUser();
    const target = await seedUser();
    const c = await loggedInAal2(admin);
    clock.advance(STALE_MS);
    const stale = await c.post('/auth/impersonate', { target: target.ref.id });
    expect(stale.status).to.eq(403);
    expect(stale.body).to.have.property('error', 'fresh_auth_required');
    resetRecorders();
    const res = await c.post('/auth/impersonate', { target: target.ref.id, password: admin.password });
    expect(res.status, JSON.stringify(res.body)).to.eq(200);
    expect(reauthAttempts(), 'verified once, by the route').to.have.length(1);
  });
});
