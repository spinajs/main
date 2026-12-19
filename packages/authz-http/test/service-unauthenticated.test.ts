import 'mocha';
import { expect } from 'chai';
import { BaseController, BasePath, Get, Ok, Policy, Req } from '@spinajs/http';
import type { Request } from '@spinajs/http';

import { HasPrincipal, IsAuthenticated } from '../src/index.js';
import { startApp, stopApp } from './support/app.js';
import type { TestApp } from './support/app.js';

@BasePath('service-auth')
class ServiceAuthRoutes extends BaseController {
  @Get('principal')
  @Policy(HasPrincipal)
  public principal(@Req() req: Request) {
    return new Ok(req.storage.Principal);
  }

  @Get('authenticated')
  @Policy(IsAuthenticated)
  public authenticated() {
    return new Ok({ ok: true });
  }
}

describe('a service entry with authenticated: false', function () {
  this.timeout(15000);

  let app: TestApp;
  const get = (path: string, header: string, token: string) => app.request().get(path).set('Accept', 'application/json').set(header, token);

  before(async () => {
    app = await startApp({
      controllers: [ServiceAuthRoutes],
      config: {
        'authz.http.services': [
          { name: 'scraper', header: 'X-Scrape', token: 's3cret', authenticated: false },
          { name: 'billing', header: 'X-Billing', token: 'b1lling' },
          { name: 'reports', header: 'X-Reports', token: 'rep0rts', authenticated: true },
        ],
      },
    });
  });

  after(async () => {
    await stopApp();
  });

  it('yields an unauthenticated service:<name>', async () => {
    const res = await get('/service-auth/principal', 'x-scrape', 's3cret');

    expect(res).to.have.status(200);
    expect(res.body).to.deep.eq({ type: 'service', id: 'scraper', authenticated: false, source: 'service', attributes: {} });
  });

  it('yields an authenticated one when the key is unset or true', async () => {
    expect((await get('/service-auth/principal', 'x-billing', 'b1lling')).body).to.deep.include({ id: 'billing', authenticated: true });
    expect((await get('/service-auth/principal', 'x-reports', 'rep0rts')).body).to.deep.include({ id: 'reports', authenticated: true });
  });

  it('fails IsAuthenticated with 401 and passes HasPrincipal', async () => {
    const refused = await get('/service-auth/authenticated', 'x-scrape', 's3cret');

    expect(refused).to.have.status(401);
    expect(refused.body).to.deep.include({ error: 'unauthenticated', detail: 'this route needs an authenticated principal' });
    expect(await get('/service-auth/principal', 'x-scrape', 's3cret')).to.have.status(200);
  });

  it('passes IsAuthenticated by default', async () => {
    expect(await get('/service-auth/authenticated', 'x-billing', 'b1lling')).to.have.status(200);
  });
});
