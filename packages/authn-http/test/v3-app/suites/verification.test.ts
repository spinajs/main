import 'mocha';
import { expect } from 'chai';
import { PasswordService } from '@spinajs/authn/contracts';

import { PASSWORD_HARD_CAP } from '../../../src/v3/index.js';
import { expectRefused } from '../answers.js';
import { Client, bind, fakeTokenOf, loggedIn, loggedInPending, seedUser, startApp, stopApp, withToken } from '../app.js';
import type { HttpResponse } from '@spinajs/authn-testing';
import { RecordingPasswordService } from './password-service.js';
import { mountedRoutes } from './route-table.js';

const VERIFICATION_ROUTES_V3 = ['POST /auth/verify/request', 'POST /auth/verify'];

const fake = new RecordingPasswordService();

const ACK = { Ok: true };

function expectInvalidSecret(res: HttpResponse): void {
  expect(res.status, JSON.stringify(res.body)).to.eq(400);
  expect(res.body).to.deep.eq({ error: 'invalid_secret', message: 'the verification link is invalid or has expired' });
  expect(res.headers['cache-control']).to.eq('no-store');
}

describe('address verification routes over a recording PasswordService', function () {
  this.timeout(60000);

  before(() => startApp({ register: (c) => bind(c, PasswordService, 'V3AppPasswordService', () => fake) }));
  after(stopApp);

  beforeEach(() => fake.reset());

  it('mounts both routes once', async () => {
    const routes = await mountedRoutes();
    for (const route of VERIFICATION_ROUTES_V3) expect(routes.filter((r) => r === route), route).to.have.length(1);
  });

  describe('POST /auth/verify/request', () => {
    it('without a session answers 401 and never reaches the service', async () => {
      const res = await new Client().post('/auth/verify/request', {});
      expectRefused(res, 401, 'unauthenticated');
      expect(fake.calls.requestVerification).to.deep.eq([]);
    });

    it('with a session answers 202 without caching and asks for the session identity, with the client ip', async () => {
      const u = await seedUser();
      const c = await loggedIn(u);
      const res = await c.post('/auth/verify/request', {});
      expect(res.status, JSON.stringify(res.body)).to.eq(202);
      expect(res.body).to.deep.eq(ACK);
      expect(res.headers['cache-control']).to.eq('no-store');
      const [id, ctx] = fake.calls.requestVerification[0];
      expect(id).to.deep.eq(u.ref);
      expect(ctx.purpose).to.eq('request');
      expect(ctx.ip).to.be.a('string');
    });

    it('a throttled request answers 429 with Retry-After', async () => {
      const c = await loggedIn(await seedUser());
      fake.answer.requestVerification = async () => ({ status: 'throttled', retryAfterSeconds: 59.5 });
      const res = await c.post('/auth/verify/request', {});
      expectRefused(res, 429, 'throttled');
      expect(res.headers['retry-after']).to.eq('60');
    });

    it('a pending session gets 401 and a token gets 403 session_required', async () => {
      const u = await seedUser();
      const pending = await loggedInPending(u);
      expect((await pending.post('/auth/verify/request', {})).status).to.eq(401);

      const v = await seedUser();
      const byToken = await withToken(fakeTokenOf(v.ref)).post('/auth/verify/request', {});
      expectRefused(byToken, 403, 'session_required');
      expect(fake.calls.requestVerification).to.deep.eq([]);
    });
  });

  describe('POST /auth/verify', () => {
    it('a valid secret answers 200 to an anonymous caller and hands the secret to redeemVerification', async () => {
      const res = await new Client().post('/auth/verify', { secret: 'kit-verify-secret' });
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
      expect(res.body).to.deep.eq(ACK);
      expect(res.headers['cache-control']).to.eq('no-store');
      const [secret, ctx] = fake.calls.redeemVerification[0];
      expect(secret).to.eq('kit-verify-secret');
      expect(ctx.purpose).to.eq('request');
    });

    it('an invalid secret answers 400 with one body, the same for a missing or over-long secret, which never reach the service', async () => {
      fake.answer.redeemVerification = async () => ({ status: 'invalid' });
      expectInvalidSecret(await new Client().post('/auth/verify', { secret: 'wrong' }));
      expect(fake.calls.redeemVerification).to.have.length(1);
      for (const body of [{}, { secret: '' }, { secret: 42 }, { secret: 'x'.repeat(PASSWORD_HARD_CAP + 1) }]) {
        expectInvalidSecret(await new Client().post('/auth/verify', body));
      }
      expect(fake.calls.redeemVerification).to.have.length(1);
    });

    it('an unknown field answers 400 invalid_field (D5) and never reaches the service', async () => {
      const res = await new Client().post('/auth/verify', { secret: 'kit-verify-secret', token: 'x' });
      expectRefused(res, 400, 'invalid_field');
      expect(fake.calls.redeemVerification).to.deep.eq([]);
    });
  });
});
