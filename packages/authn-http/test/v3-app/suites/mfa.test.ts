import 'mocha';
import { expect } from 'chai';
import { isNonEmptyString } from '@spinajs/util';

import { AUTHN_FAILURE_BODY } from '../../../src/v3/index.js';
import { AUTHN_PROBE_PATH } from '../../v3/probe.js';
import { Client, V3AppResponseExtension, config, guard, loggedIn, loggedInAal2, read, resetRecorders, rowsOf, seedUser, sessionSetCookie, startApp, step, stopApp, throttle } from '../app.js';
import type { KitUser } from '../app.js';

const probe = async (c: Client) => (await c.get(`/${AUTHN_PROBE_PATH}`)).body;

async function pending(u: KitUser): Promise<Client> {
  step.enrol(u.ref);
  const c = new Client();
  const res = await c.post('/auth/login', { login: u.login, password: u.password }, { 'User-Agent': 'v3-app-mfa' });
  expect(res.status).to.eq(200);
  expect(res.body).to.deep.eq({ MfaRequired: ['totp'], MfaEnrol: [] });
  return c;
}

/** DefaultMfaPolicy reads authn.mfa.policy.force on every login. */
function setForce(on: boolean): void {
  config().set('authn.mfa.policy.force', on);
}

describe('MFA completion of a pending session', function () {
  this.timeout(60000);

  before(() => startApp());
  after(stopApp);

  beforeEach(resetRecorders);

  it('release gate (N8a-D8): an MFA-enrolled user never logs in with the password alone', async () => {
    const u = await seedUser();
    const c = await pending(u);
    expect(c.cookie, 'the pending session cookie').to.not.eq(null);
    expect(await probe(c), 'a pending session yields no principal').to.have.property('principal', null);
    expect((await c.get('/user/sessions')).status).to.eq(401);
    const other = await seedUser();
    const imp = await c.post('/auth/impersonate', { target: other.ref.id, password: u.password });
    expect(imp.status, 'SR-07 pending session cannot impersonate').to.be.oneOf([401, 403]);
    expect((await c.post('/auth/active-role', { role: 'editor' })).status, 'a pending session cannot switch role').to.be.oneOf([401, 403]);
    expect(await probe(c)).to.have.property('principal', null);
  });

  it('A09 verify: elevates to aal2, rotates the id, keeps the stored client data, answers the mfa extensions', async () => {
    const u = await seedUser();
    const c = await pending(u);
    const before = c.cookie;
    resetRecorders();
    const res = await c.post('/auth/mfa/verify', { code: step.nextCode(u.ref) });
    expect(res.status, JSON.stringify(res.body)).to.eq(200);
    expect(c.cookie).to.not.eq(before);
    expect(res.body).to.have.deep.property('Identity', { type: 'user', id: u.ref.id });
    expect(res.body).to.have.property('Authn').that.includes({ assurance: 'aal2' });
    expect(res.body).to.have.property('Access').that.includes({ kind: 'mfa' });
    expect(V3AppResponseExtension.calls.map((x) => x.kind)).to.deep.eq(['mfa']);

    const p = await probe(c);
    expect(p).to.have.nested.property('principal.id', u.ref.id);
    expect(p).to.have.nested.property('principal.authn').that.deep.includes({ assurance: 'aal2', mfa: ['totp'] });
    expect((await new Client(before).get('/auth')).status, 'the pending id is dead').to.eq(401);
    const [row] = rowsOf(await c.get('/user/sessions'));
    expect(row).to.include({ UserAgent: 'v3-app-mfa', Current: true });
    expect(row.Ip).to.be.a('string');
  });

  it('passes ctx purpose login with the pending session to completeMfa (counted in the mfa flow)', async () => {
    const u = await seedUser();
    const c = await pending(u);
    resetRecorders();
    await c.post('/auth/mfa/verify', { code: step.nextCode(u.ref) });
    const mfa = throttle.attempts.filter((a) => a.flow === 'mfa');
    expect(mfa).to.have.length(1);
    expect(mfa[0].ctx.purpose).to.eq('login');
    expect(mfa[0].ctx.ip).to.be.a('string');
    expect(mfa[0].ctx.session?.state).to.eq('pending');
  });

  it('a wrong code answers the one failure body and the session stays pending', async () => {
    const u = await seedUser();
    const c = await pending(u);
    const before = c.cookie;
    const res = await c.post('/auth/mfa/verify', { code: '000000x' });
    expect(res.status).to.eq(401);
    expect(res.body).to.deep.eq(AUTHN_FAILURE_BODY);
    expect(res.headers['retry-after']).to.eq(undefined);
    expect(c.cookie).to.eq(before);
    expect((await c.get('/auth')).body).to.deep.eq({ MfaRequired: ['totp'], MfaEnrol: [] });
  });

  it('an answer of a security key with an RSA key, about 1300 characters, reaches the step', async () => {
    const u = await seedUser();
    const c = await pending(u);
    const calls = step.verifyCalls.length;
    await c.post('/auth/mfa/verify', { code: JSON.stringify({ challengeId: 'c', response: { signature: 'x'.repeat(1300) } }) });
    expect(step.verifyCalls.length).to.eq(calls + 1);
  });

  it('a code that is not a string, empty or over 65536 characters fails without reaching the step', async () => {
    const u = await seedUser();
    const c = await pending(u);
    const calls = step.verifyCalls.length;
    for (const code of [undefined, '', 42, ['1'], 'x'.repeat(65537)]) {
      const res = await c.post('/auth/mfa/verify', { code });
      expect(res.status, JSON.stringify(code)).to.eq(401);
      expect(res.body).to.deep.eq(AUTHN_FAILURE_BODY);
    }
    expect(step.verifyCalls.length).to.eq(calls);
  });

  it('a throttled completion answers the one failure body with Retry-After', async () => {
    const u = await seedUser();
    const c = await pending(u);
    throttle.refuse(5);
    const res = await c.post('/auth/mfa/verify', { code: step.nextCode(u.ref) });
    expect(res.status).to.eq(401);
    expect(res.body).to.deep.eq(AUTHN_FAILURE_BODY);
    expect(res.headers['retry-after']).to.eq('5');
  });

  it('takes the step from the body when it is a pending step, else the first pending step', async () => {
    const u = await seedUser();
    const c = await pending(u);
    expect((await c.post('/auth/mfa/verify', { code: step.nextCode(u.ref), step: 'no-such-step' })).status).to.eq(200);
    const v = await seedUser();
    const d = await pending(v);
    expect((await d.post('/auth/mfa/verify', { code: step.nextCode(v.ref), step: 'totp' })).status).to.eq(200);
  });

  it('a recovery code completes the login once (A10)', async () => {
    const u = await seedUser();
    const c = await pending(u);
    const [code] = await step.regenerateRecoveryCodes!(u.ref);
    const before = c.cookie;
    const res = await c.post('/auth/mfa/recovery', { code });
    expect(res.status, JSON.stringify(res.body)).to.eq(200);
    expect(c.cookie).to.not.eq(before);
    expect(await probe(c)).to.have.nested.property('principal.authn.assurance', 'aal2');

    const again = await pending(u);
    const reuse = await again.post('/auth/mfa/recovery', { code });
    expect(reuse.status).to.eq(401);
    expect(reuse.body).to.deep.eq(AUTHN_FAILURE_BODY);
  });

  describe('POST /auth/mfa/challenge', () => {
    const ACK = { Ok: true };

    it('asks the pending step to send its code for the session identity and answers 202 without caching', async () => {
      const u = await seedUser();
      const c = await pending(u);
      step.challenges.length = 0;
      const res = await c.post('/auth/mfa/challenge', {});
      expect(res.status, JSON.stringify(res.body)).to.eq(202);
      expect(res.body).to.deep.eq(ACK);
      expect(res.headers['cache-control']).to.eq('no-store');
      expect(step.challenges).to.have.length(1);
      expect(step.challenges[0].id).to.deep.eq(u.ref);
      expect(step.challenges[0].ctx).to.include({ purpose: 'login' });
      expect(step.challenges[0].ctx.ip).to.be.a('string');
      expect(step.challenges[0].ctx.session?.state).to.eq('pending');
      expect((await c.get('/auth')).body, 'the session stays pending').to.deep.eq({ MfaRequired: ['totp'], MfaEnrol: [] });
    });

    it('takes the step from the body when it is pending, else the first pending step', async () => {
      const u = await seedUser();
      const c = await pending(u);
      step.challenges.length = 0;
      expect((await c.post('/auth/mfa/challenge', { step: 'totp' })).status).to.eq(202);
      expect((await c.post('/auth/mfa/challenge', { step: 'no-such-step' })).status).to.eq(202);
      expect(step.challenges).to.have.length(2);
    });

    it('answers 202 and calls nothing for a step that offers no challenge', async () => {
      const u = await seedUser();
      const c = await pending(u);
      const offered = step.challenge;
      step.challenges.length = 0;
      step.challenge = undefined;
      try {
        const res = await c.post('/auth/mfa/challenge', {});
        expect(res.status).to.eq(202);
        expect(res.body).to.deep.eq(ACK);
        expect(step.challenges).to.have.length(0);
      } finally {
        step.challenge = offered;
      }
    });

    it('a step that throws still answers 202, with nothing of the error in the answer', async () => {
      const u = await seedUser();
      const c = await pending(u);
      const offered = step.challenge;
      step.challenge = async () => {
        throw new Error(`mail down for ${u.login}`);
      };
      try {
        const res = await c.post('/auth/mfa/challenge', {});
        expect(res.status).to.eq(202);
        expect(JSON.stringify(res.body)).to.not.contain(u.login);
      } finally {
        step.challenge = offered;
      }
    });

    it('needs a session: none 401', async () => {
      expect((await new Client().post('/auth/mfa/challenge', {})).status).to.eq(401);
    });

    it('an active session: an enrolled step sends its code to the session identity, and the code steps the session up', async () => {
      const u = await seedUser();
      const c = await loggedIn(u);
      step.enrol(u.ref);
      step.challenges.length = 0;
      for (const body of [{}, { step: 'totp' }, { step: 'no-such-step' }]) {
        const res = await c.post('/auth/mfa/challenge', body);
        expect([res.status, res.body], JSON.stringify(body)).to.deep.eq([202, ACK]);
      }
      expect(step.challenges.map((x) => [x.id, x.ctx.session?.state])).to.deep.eq(Array.from({ length: 3 }, () => [u.ref, 'active']));

      const before = Date.now();
      expect((await c.post('/auth/mfa/step-up', { code: step.nextCode(u.ref) })).status).to.eq(200);
      const p = await probe(c);
      expect(p).to.have.nested.property('principal.authn.assurance', 'aal2');
      expect(Date.parse(read(p, isNonEmptyString, 'principal.authn.mfaAt'))).to.be.within(before, Date.now());
    });

    it('an active session of an identity enrolled in no step: 202, and nothing is sent', async () => {
      const c = await loggedIn(await seedUser());
      step.challenges.length = 0;
      const res = await c.post('/auth/mfa/challenge', { step: 'totp' });
      expect([res.status, res.body]).to.deep.eq([202, ACK]);
      expect(step.challenges).to.have.length(0);
    });

    it('an impersonation: 403 impersonating, and the target gets no code', async () => {
      await guard.allowAll();
      const target = await seedUser();
      const c = await loggedInAal2(await seedUser());
      expect((await c.post('/auth/impersonate', { target: target.ref.id })).status).to.eq(200);
      step.enrol(target.ref);
      step.challenges.length = 0;
      const res = await c.post('/auth/mfa/challenge', {});
      expect([res.status, (res.body as { error?: string }).error]).to.deep.eq([403, 'impersonating']);
      expect(step.challenges).to.have.length(0);
    });
  });

  describe('POST /auth/mfa/step-up', () => {
    const enrolled = async () => {
      const u = await seedUser();
      const c = await loggedIn(u);
      step.enrol(u.ref);
      resetRecorders();
      return { u, c };
    };

    it('the right code: a new session id, aal2 in the answer, no caching, counted in the mfa flow', async () => {
      const { u, c } = await enrolled();
      const before = c.cookie!;
      const res = await c.post('/auth/mfa/step-up', { step: 'totp', code: step.nextCode(u.ref) });
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
      expect(res.headers['cache-control']).to.eq('no-store');
      expect((res.body as { Authn?: unknown }).Authn).to.include({ assurance: 'aal2' });
      expect(c.cookie).to.not.eq(before);
      expect((await new Client(before).get('/auth')).status, 'the old id is dead').to.eq(401);
      expect(throttle.attempts.filter((a) => a.flow === 'mfa')).to.have.length(1);
    });

    it('a wrong code answers the one failure body without a cookie or Retry-After', async () => {
      const { c } = await enrolled();
      const res = await c.post('/auth/mfa/step-up', { step: 'totp', code: '000000x' });
      expect([res.status, res.body]).to.deep.eq([401, AUTHN_FAILURE_BODY]);
      expect(sessionSetCookie(res)).to.eq(undefined);
      expect(res.headers['retry-after']).to.eq(undefined);
    });

    it('a throttled one answers the one failure body with Retry-After', async () => {
      const { u, c } = await enrolled();
      throttle.refuse(42);
      const res = await c.post('/auth/mfa/step-up', { step: 'totp', code: step.nextCode(u.ref) });
      expect([res.status, res.body, res.headers['retry-after']]).to.deep.eq([401, AUTHN_FAILURE_BODY, '42']);
    });

    it('an answer of a security key, longer than a password may be, reaches the step', async () => {
      const { c } = await enrolled();
      const calls = step.verifyCalls.length;
      const res = await c.post('/auth/mfa/step-up', { code: JSON.stringify({ challengeId: 'c', response: { signature: 'x'.repeat(1300) } }) });
      expect(step.verifyCalls.length).to.eq(calls + 1);
      expect([res.status, res.body], 'no such key is enrolled').to.deep.eq([401, AUTHN_FAILURE_BODY]);
    });

    it('needs a session: none 401 unauthenticated', async () => {
      const res = await new Client().post('/auth/mfa/step-up', { step: 'totp', code: '123456' });
      expect([res.status, (res.body as { error?: string }).error]).to.deep.eq([401, 'unauthenticated']);
    });
  });

  it('the MFA routes take only a pending session: none 401, active 403', async () => {
    for (const path of ['/auth/mfa/verify', '/auth/mfa/recovery']) {
      expect((await new Client().post(path, { code: '123456' })).status, path).to.eq(401);
      const active = await loggedIn(await seedUser());
      const res = await active.post(path, { code: '123456' });
      expect(res.status, path).to.eq(403);
      expect(res.body).to.have.property('error', 'mfa_not_pending');
    }
  });

  describe('under authn.mfa.policy.force', () => {
    before(() => setForce(true));
    after(() => setForce(false));

    it('a user enrolled in no step gets a pending session that must enrol (MfaEnrol), reaches the enrolment routes and nothing else', async () => {
      const u = await seedUser();
      const c = new Client();
      const login = await c.post('/auth/login', { login: u.login, password: u.password });
      expect(login.status).to.eq(200);
      expect(login.body).to.deep.eq({ MfaRequired: ['totp'], MfaEnrol: ['totp'] });
      expect((await c.get('/auth')).body).to.deep.eq({ MfaRequired: ['totp'], MfaEnrol: ['totp'] });
      const enrol = await c.post('/v3-app-enrol-stub');
      expect(enrol.status, JSON.stringify(enrol.body)).to.eq(200);
      expect(enrol.body).to.have.deep.property('identity', { type: 'user', id: u.ref.id });
      expect((await c.get('/user/sessions')).status).to.eq(401);
      expect(await probe(c)).to.have.property('principal', null);
    });

    it('a pending session of an enrolled user does not reach the enrolment routes: 403 enrolment_closed', async () => {
      const u = await seedUser();
      const c = await pending(u);
      const res = await c.post('/v3-app-enrol-stub');
      expect(res.status).to.eq(403);
      expect(res.body).to.have.property('error', 'enrolment_closed');
    });

    it('an active session reaches the enrolment stub through Authenticated; an anonymous caller does not', async () => {
      expect((await new Client().post('/v3-app-enrol-stub')).status).to.eq(401);
      const active = await loggedInAal2(await seedUser());
      expect((await active.post('/v3-app-enrol-stub')).status).to.eq(200);
    });
  });

  it('without force, a user enrolled in no step logs in with no MFA and the pending-only enrolment window stays shut', async () => {
    const u = await seedUser();
    const c = await loggedIn(u);
    expect(await probe(c)).to.have.nested.property('principal.id', u.ref.id);
    expect((await c.post('/v3-app-enrol-stub')).status, 'an active session passes through Authenticated').to.eq(200);
  });
});
