import 'mocha';
import { expect } from 'chai';
import { Intl } from '@spinajs/intl';
import type { TestApp } from '@spinajs/testing';
import { httpApp, req, TestConfiguration } from './common.js';
import { BaseController, BasePath, Controllers, Get, HttpServer, Ok } from '../src/index.js';

@BasePath('themes')
class ThemeController extends BaseController {
  @Get()
  public choose() {
    return new Ok({}, { Coockies: [{ Name: 'theme', Value: 'dark', Options: {} }] });
  }

  @Get()
  public pin() {
    return new Ok({}, { Coockies: [{ Name: '__Host-pin', Value: '1', Options: { secure: true, path: '/' } }] });
  }
}

class SameSiteOnly extends TestConfiguration {
  public async load(): Promise<void> {
    await super.load();
    (this.Config as { http: { cookie: object } }).http.cookie = { secret: 'test-cookie-secret', options: { sameSite: 'lax' } };
  }
}

class SharedDomain extends TestConfiguration {
  public async load(): Promise<void> {
    await super.load();
    (this.Config as { http: { cookie: object } }).http.cookie = { secret: 'test-cookie-secret', options: { domain: 'example.com' } };
  }
}

describe('http.cookie.options in a reply', function () {
  this.timeout(15_000);

  let app: TestApp;

  async function start(configuration: typeof TestConfiguration): Promise<void> {
    app = await httpApp({ configuration, register: (c) => c.register(ThemeController).as(BaseController), resolve: [Intl, Controllers] });
    await (await app.resolve(HttpServer)).start();
  }

  async function cookieOf(path: string): Promise<string> {
    const res = await req().get(path).set('Accept', 'application/json');
    return (res.headers as Record<string, string[]>)['set-cookie'][0];
  }

  afterEach(() => app.dispose());

  it('keeps HttpOnly and the default age when the app sets SameSite alone', async () => {
    await start(SameSiteOnly);

    const cookie = await cookieOf('themes/choose');
    expect(cookie).to.match(/^theme=dark; Max-Age=900; /);
    expect(cookie).to.contain('; HttpOnly');
    expect(cookie).to.contain('; SameSite=Lax');
  });

  it('gives the configured domain to every cookie but one with the __Host- prefix', async () => {
    await start(SharedDomain);

    expect(await cookieOf('themes/choose')).to.contain('; Domain=example.com');
    expect(await cookieOf('themes/pin')).to.match(/^__Host-pin=1; /).and.not.contain('Domain');
  });
});
