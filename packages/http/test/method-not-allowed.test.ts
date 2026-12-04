import 'mocha';
import { expect } from 'chai';
import { Forbidden } from '@spinajs/exceptions';
import { Intl } from '@spinajs/intl';
import type { TestApp } from '@spinajs/testing';
import type { Request } from 'express';

import { httpApp, req } from './common.js';
import { BaseController, BasePath, BasePolicy, Controllers, Get, HttpServer, Ok, Policy, Post } from '../src/index.js';

const USER_HEADER = 'x-mna-user';

class SignedInOnly extends BasePolicy {
  public isEnabled(): boolean {
    return true;
  }

  public execute(req: Request): Promise<void> {
    return req.header(USER_HEADER) ? Promise.resolve() : Promise.reject(new Forbidden());
  }
}

@BasePath('mna')
class MethodsController extends BaseController {
  @Get('reset/:token')
  public resetGet() {
    return new Ok({});
  }

  @Post('reset/:token')
  public resetPost() {
    return new Ok({});
  }

  @Get('only-get')
  public onlyGet() {
    return new Ok({ served: true });
  }

  @Get('vault/:id')
  @Policy(SignedInOnly)
  public vault() {
    return new Ok({});
  }
}

const allowOf = (res: { header: unknown }): string | undefined => (res.header as Record<string, string | undefined>).allow;

describe('http: a method the path is not served with', function () {
  this.timeout(30000);

  let app: TestApp;

  before(async () => {
    app = await httpApp({ register: (c) => c.register(MethodsController).as(BaseController), resolve: [Intl, Controllers] });
    await (await app.resolve(HttpServer)).start();
  });

  after(() => app.dispose());

  it('answers 405 with the methods OPTIONS lists for the same path', async () => {
    const token = 'Zq7allowTokenPd3';
    const options = await req().options(`mna/reset/${token}`);
    const res = await req().put(`mna/reset/${token}`).set('Accept', 'application/json');

    expect(options.status).to.eq(200);
    expect(res.status, res.text).to.eq(405);
    expect(allowOf(res)).to.eq(allowOf(options)).and.to.eq('GET, HEAD, POST');
    expect(res.type).to.eq('application/problem+json');
    expect(res.body).to.deep.eq({ type: 'about:blank', title: 'Method Not Allowed', status: 405, detail: 'Method not allowed', instance: '/mna/reset/:token' });
    expect(res.text).to.not.contain(token);
  });

  it('answers 405 to DELETE on a GET-only route', async () => {
    const res = await req().delete('mna/only-get').set('Accept', 'application/json');

    expect(res.status, res.text).to.eq(405);
    expect(allowOf(res)).to.eq('GET, HEAD');
  });

  it('keeps 404 for a path no route serves under any method', async () => {
    const res = await req().put('mna/nowhere/Zq7allowMissKe2').set('Accept', 'application/json');

    expect(res.status, res.text).to.eq(404);
    expect(allowOf(res)).to.eq(undefined);
    expect((res.body as { detail?: string }).detail).to.eq('Route not found');
  });

  it('serves HEAD on a GET-only route as GET', async () => {
    const res = await req().head('mna/only-get');

    expect(res.status).to.eq(200);
    expect(allowOf(res)).to.eq(undefined);
  });

  it('tells a caller without credentials no more about a route behind a policy than OPTIONS does', async () => {
    const anonymousGet = await req().get('mna/vault/7').set('Accept', 'application/json');
    const anonymousOptions = await req().options('mna/vault/7');
    const anonymousPut = await req().put('mna/vault/7').set('Accept', 'application/json');
    const signedInPut = await req().put('mna/vault/7').set('Accept', 'application/json').set(USER_HEADER, 'u1');
    const signedInGet = await req().get('mna/vault/7').set('Accept', 'application/json').set(USER_HEADER, 'u1');

    expect(anonymousGet.status, anonymousGet.text).to.eq(403);
    expect(anonymousOptions.status).to.eq(200);
    expect(allowOf(anonymousOptions)).to.eq('GET, HEAD');
    expect(anonymousPut.status, anonymousPut.text).to.eq(405);
    expect(allowOf(anonymousPut)).to.eq(allowOf(anonymousOptions));
    expect(signedInPut.status).to.eq(405);
    expect(allowOf(signedInPut)).to.eq(allowOf(anonymousPut));
    expect(signedInPut.text).to.eq(anonymousPut.text);
    expect(signedInGet.status, signedInGet.text).to.eq(200);
  });
});
