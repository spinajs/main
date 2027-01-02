import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { PasswordService } from '@spinajs/authn/contracts';
import { FakeClock, planCases, runAuthnBehaviour } from '@spinajs/authn-testing';
import type { Facet, HttpResponse } from '@spinajs/authn-testing';

import { expectFailureBody } from '../answers.js';
import { Client, clearLog, logLines } from '../app.js';
import { stoppedClock } from '../clock.js';
import { mfaEnrolmentRoutesSuite } from '../suites/mfa-enrolment.js';
import { ownFactorSuite } from '../suites/own-factor.js';
import { keyRoutesSuite } from '../suites/keys.js';
import { tokenRoutesSuite } from '../suites/tokens.js';
import { tokenEndToEndSuite } from '../suites/token-e2e.js';
import { credentialAdminRoutesSuite } from '../suites/credential-admin.js';
import { ROUTES } from './harness.js';
import { PASSWORD_ROUTES, n8bHarness } from './n8b-harness.js';
import type { LaneHarness } from './n8b-harness.js';

const RULES = ['A09', 'A10', 'A11', 'A13', 'A14', 'A17', 'A25', 'A30'] as const;

/**
 * Facets with a case that needs what other packages have (the TOTP storage, an external login, a JWS verifier); every
 * other one is claimed. The other cases of A10/totp and A10/flow run here too, but go pending without a failure when a
 * need or a configuration key of theirs is gone: authn-totp and authn claim these two.
 */
const PENDING: readonly Facet[] = ['A10/totp', 'A10/flow', 'A13/oidc', 'A17/jws'];
const CLAIM = [...new Set(planCases([...RULES]).map((p) => p.kase.facet))].filter((f) => !PENDING.includes(f));

const ALICE = { login: 'lane-alice@example.test', password: 'Lane-Alice-Pass-1' };

const everything = (answers: readonly HttpResponse[]): string => [...answers.map((r) => `${JSON.stringify(r.body)} ${JSON.stringify(r.headers)} ${r.setCookie.join(' ')}`), ...logLines()].join('\n');

describe('N8b behaviour rules over HTTP on the real strategy packages (test/v3-app)', function () {
  before(async function () {
    this.timeout(120000);
    // The first boot loads the strategy packages, which can use up a case's time limit.
    await (await n8bHarness({ rule: 'A11', facet: 'A11/http', caseName: 'warm up', clock: new FakeClock(), config: {} })).dispose!();
  });

  runAuthnBehaviour([...RULES], n8bHarness, { title: 'authn-http: N8b plan list and A09', claim: CLAIM, timeoutMs: 60000 });

  describe('MFA enrolment routes on authn-totp (task 2)', function () {
    this.timeout(60000);
    mfaEnrolmentRoutesSuite();
  });

  describe('the factor of the login and the second factor', function () {
    this.timeout(60000);
    ownFactorSuite();
  });

  describe('token routes on authn-token (task 3)', function () {
    this.timeout(60000);
    tokenRoutesSuite();
  });

  describe('tokens through the whole stack (T3 task 2)', function () {
    this.timeout(60000);
    tokenEndToEndSuite();
  });

  describe('key routes on authn-keys (task 4)', function () {
    this.timeout(60000);
    keyRoutesSuite();
  });

  describe('credential admin routes (task 5)', function () {
    this.timeout(60000);
    credentialAdminRoutesSuite();
  });

  describe('lane cases on authn-local and authn-orm', function () {
    this.timeout(60000);
    let h: LaneHarness;
    const clock = stoppedClock();

    beforeEach(async () => {
      h = await n8bHarness({ rule: 'A11', facet: 'A11/http', caseName: 'lane', clock, config: {} });
      clearLog();
    });

    afterEach(async () => {
      await h.dispose?.();
    });

    it('the routes run on LocalPasswordService', async () => {
      expect((await DI.resolve(PasswordService)).constructor.name).to.eq('LocalPasswordService');
      const res = await new Client().send({ method: 'GET', path: '/auth/password/policy' });
      expect(res.status).to.eq(200);
      expect(res.body).to.include({ minLength: 8, maxLength: 128 });
    });

    it('the reset secret travels in the mail only (SR-09): no answer, header or log line holds it or a password', async () => {
      const id = await h.seed!.user(ALICE);
      const asked = await new Client().send(PASSWORD_ROUTES.passwordResetRequest!(ALICE.login));
      expect(asked.status).to.eq(200);
      const secret = await h.outbox!.secretFor(id, 'reset');
      expect(secret, 'the mail holds the secret').to.be.a('string');
      const next = 'Lane-New-Pass-2';
      const reset = await new Client().send(PASSWORD_ROUTES.passwordReset!(ALICE.login, secret!, next));
      expect(reset.status, JSON.stringify(reset.body)).to.eq(200);
      const login = await new Client().send(ROUTES.login!(ALICE.login, next));
      expect(login.status).to.eq(200);
      expect(h.recorded.some((e) => e.type === 'password.reset'), 'the lane recorded the password events').to.eq(true);
      const seen = [everything([asked, reset, login]), JSON.stringify(h.recorded)].join('\n');
      for (const [name, value] of Object.entries({ secret: secret!, old: ALICE.password, next })) expect(seen, name).to.not.include(value);
    });

    it('a throttled reset request answers 429 with Retry-After, alike for a known and an unknown login', async () => {
      await h.seed!.user(ALICE);
      const answers: HttpResponse[] = [];
      for (const login of [ALICE.login, ALICE.login, 'lane-nobody@example.test', 'lane-nobody@example.test']) answers.push(await new Client().send(PASSWORD_ROUTES.passwordResetRequest!(login)));
      expect(answers.map((r) => r.status)).to.deep.eq([200, 429, 200, 429]);
      expect(answers[3].body).to.deep.eq(answers[1].body);
      expect(answers[3].headers['retry-after']).to.eq(answers[1].headers['retry-after']);
      expect(Number(answers[1].headers['retry-after'])).to.be.greaterThan(0);
    });

    it('PATCH /user/password through the real service: a wrong old password changes nothing and answers the login failure body', async () => {
      await h.seed!.user(ALICE);
      const c = new Client();
      await c.send(ROUTES.login!(ALICE.login, ALICE.password));
      const wrong = await c.send(PASSWORD_ROUTES.passwordChange!('Not-The-Pass-1', 'Lane-New-Pass-2'));
      expectFailureBody(wrong);
      expect((await c.send(ROUTES.whoami!())).status, 'the session stays').to.eq(200);
      expect((await new Client().send(ROUTES.login!(ALICE.login, ALICE.password))).status, 'the password stays').to.eq(200);
    });

    it('the password change events carry no password: neither the old, the new nor a wrong one', async () => {
      await h.seed!.user(ALICE);
      const c = new Client();
      await c.send(ROUTES.login!(ALICE.login, ALICE.password));
      const next = 'Lane-New-Pass-3';
      const wrong = await c.send(PASSWORD_ROUTES.passwordChange!('Not-The-Pass-1', next));
      const changed = await c.send(PASSWORD_ROUTES.passwordChange!(ALICE.password, next));
      expect([wrong.status, changed.status]).to.deep.eq([401, 200]);
      expect(h.recorded.filter((e) => e.type === 'password.change').map((e) => e.outcome)).to.deep.eq(['failure', 'success']);
      const seen = [everything([wrong, changed]), JSON.stringify(h.recorded)].join('\n');
      for (const [name, value] of Object.entries({ old: ALICE.password, next, wrong: 'Not-The-Pass-1' })) expect(seen, name).to.not.include(value);
    });
  });
});
