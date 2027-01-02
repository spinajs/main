import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { CorsMiddleware, ServerMiddleware } from '@spinajs/http';

import { Client, appOrigin, bootApp, config, startServer, stopApp, useFakes } from './app.js';

describe('http.cors on the authn routes of the started app', function () {
  this.timeout(60000);

  const LISTED = 'https://partner.example.org';
  let saved: unknown;

  // The middleware keeps the configuration it was built with, and the whole mocha process shares the container.
  const configure = (cors: unknown) => {
    config().set('http.cors', cors);
    DI.uncache(CorsMiddleware);
    DI.uncache(ServerMiddleware);
  };

  before(async () => {
    useFakes();
    await bootApp();
    saved = config().get('http.cors');
    configure({ origins: [LISTED] });
    await startServer();
  });

  after(async () => {
    await stopApp();
    configure(saved);
  });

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
