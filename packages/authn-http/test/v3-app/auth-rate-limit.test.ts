import 'mocha';
import { expect } from 'chai';

import { AUTHN_FAILURE_BODY } from '../../src/v3/index.js';
import { rateLimitHeaders } from './answers.js';
import { Client, passwordStrategy, resetRecorders, seedUser, startApp, stopApp, throttle } from './app.js';
import type { HttpResponse } from '@spinajs/authn-testing';

const KEY = 'authn.http.rateLimit.login';
const LIMIT = 4;
const WINDOW = 59;

// The app config raises every limit; each test starts an app with its own.
describe('3.0 shipped rate limits over HTTP (RL-3)', function () {
  this.timeout(60000);

  beforeEach(resetRecorders);
  afterEach(stopApp);

  it("a login over the configured limit gets the answer of the throttle: 401, the one failure body, Retry-After, no X-RateLimit-*, nothing verified", async () => {
    await startApp({ config: { [KEY]: { limit: LIMIT, windowSeconds: WINDOW } } });
    const u = await seedUser();
    const seen: HttpResponse[] = [];
    for (let i = 1; i < LIMIT; i++) seen.push(await new Client().post('/auth/login', { login: u.login }));
    throttle.refuse(60);
    const held = await new Client().post('/auth/login', { login: u.login, password: u.password });
    expect([held.status, held.headers['retry-after']], 'the throttle refused').to.deep.eq([401, '60']);
    passwordStrategy.verifyCalls.length = 0;

    // The throttle refuses once: only the rate limit can refuse the right password now.
    const limited = await new Client().post('/auth/login', { login: u.login, password: u.password });
    expect(limited.status, JSON.stringify(limited.body)).to.eq(held.status);
    expect(limited.body).to.deep.eq(held.body).and.to.deep.eq(AUTHN_FAILURE_BODY);
    expect(limited.headers['cache-control']).to.eq(held.headers['cache-control']).and.to.eq('no-store');
    expect(Number(limited.headers['retry-after'])).to.be.within(1, WINDOW);
    expect(passwordStrategy.verifyCalls, 'refused before the strategy').to.have.length(0);
    for (const res of [...seen, held, limited]) expect(rateLimitHeaders(res)).to.deep.eq([]);
  });

  it('false takes the limit off the route', async () => {
    await startApp({ config: { [KEY]: false } });
    const u = await seedUser();
    for (let i = 0; i < 3 * LIMIT; i++) {
      const res = await new Client().post('/auth/login', { login: u.login, password: u.password });
      expect(res.status, `login ${i + 1}`).to.eq(200);
      expect(rateLimitHeaders(res)).to.deep.eq([]);
    }
  });

  it('unset, the shipped 30 a minute applies', async () => {
    await startApp({ config: { [KEY]: undefined } });
    for (let i = 0; i < 30; i++) {
      const res = await new Client().post('/auth/login', { login: 'nobody@example.test', password: 'wrong-password' });
      expect([res.status, res.headers['retry-after']], `failed login ${i + 1}`).to.deep.eq([401, undefined]);
    }
    const limited = await new Client().post('/auth/login', { login: 'nobody@example.test', password: 'wrong-password' });
    expect(limited.status).to.eq(401);
    expect(limited.body).to.deep.eq(AUTHN_FAILURE_BODY);
    expect(Number(limited.headers['retry-after'])).to.be.within(1, 60);
    expect(rateLimitHeaders(limited)).to.deep.eq([]);
  });
});
