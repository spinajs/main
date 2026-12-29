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
}

class SameSiteOnly extends TestConfiguration {
  public async load(): Promise<void> {
    await super.load();
    (this.Config as { http: { cookie: object } }).http.cookie = { secret: 'test-cookie-secret', options: { sameSite: 'lax' } };
  }
}

describe('http.cookie.options in a reply', function () {
  this.timeout(15_000);

  let app: TestApp;

  before(async () => {
    app = await httpApp({ configuration: SameSiteOnly, register: (c) => c.register(ThemeController).as(BaseController), resolve: [Intl, Controllers] });
    await (await app.resolve(HttpServer)).start();
  });

  after(() => app.dispose());

  it('keeps HttpOnly and the default age when the app sets SameSite alone', async () => {
    const res = await req().get('themes/choose').set('Accept', 'application/json');

    const [cookie] = (res.headers as Record<string, string[]>)['set-cookie'];
    expect(cookie).to.match(/^theme=dark; Max-Age=900; /);
    expect(cookie).to.contain('; HttpOnly');
    expect(cookie).to.contain('; SameSite=Lax');
  });
});
