import 'mocha';
import { expect } from 'chai';

import { Client, appOrigin, startApp, stopApp } from './app.js';

describe('http.cors on the authn routes of the started app', function () {
  this.timeout(60000);

  const LISTED = 'https://partner.example.org';

  before(() => startApp({ config: { 'http.cors': { origins: [LISTED] } } }));
  after(stopApp);

  const allowed = async (origin: string) => (await new Client().get('/auth', { Origin: origin })).headers['access-control-allow-origin'];

  it('answers a listed origin with its CORS header, and another origin without one', async () => {
    expect(await allowed(LISTED)).to.eq(LISTED);
    expect(await allowed('https://evil.example.net')).to.eq(undefined);
  });

  it('answers the preflight of a login from a listed origin', async () => {
    const res = await fetch(`${appOrigin()}/auth/login`, { method: 'OPTIONS', headers: { Origin: LISTED, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } });
    expect(res.status).to.eq(204);
    expect(res.headers.get('access-control-allow-origin')).to.eq(LISTED);
  });
});
