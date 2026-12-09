import 'mocha';
import { expect } from 'chai';
import type { Class } from '@spinajs/di';
import { Intl } from '@spinajs/intl';
import type { TestApp } from '@spinajs/testing';

import { httpApp, req, TestConfiguration } from './common.js';
import { BaseController, BasePath, Body, Controllers, Cookie, Get, Header, HttpServer, Ok, Post, Query } from '../src/index.js';

const shown = (n: bigint | null | undefined) => (n === null || n === undefined ? 'absent' : n.toString());

@BasePath('absent-bigint')
class AbsentBigIntController extends BaseController {
  @Get('query')
  public query(@Query() n?: bigint) {
    return new Ok({ n: shown(n) });
  }

  @Get('header')
  public header(@Header('x-n') n?: bigint) {
    return new Ok({ n: shown(n) });
  }

  @Get('cookie')
  public cookie(@Cookie() n?: bigint) {
    return new Ok({ n: shown(n) });
  }

  @Post('body')
  public body(@Body() n: bigint, @Body() note: string) {
    return new Ok({ n: shown(n), note });
  }

  @Get('required')
  public required(@Query(undefined, { required: true }) n: bigint) {
    return new Ok({ n: shown(n) });
  }
}

class AbsentBigIntConfiguration extends TestConfiguration {}

const CONTROLLERS: Class<BaseController>[] = [AbsentBigIntController];

describe('An absent bigint argument', function () {
  this.timeout(30000);

  let app: TestApp;
  let server: HttpServer;

  before(async () => {
    app = await httpApp({
      configuration: AbsentBigIntConfiguration,
      register: (c) => {
        for (const type of CONTROLLERS) c.register(type).as(BaseController);
      },
      resolve: [Intl, Controllers],
    });
    server = await app.resolve(HttpServer);
    await new Promise<void>((resolve) => server.Server.listen(0, '127.0.0.1', resolve));
  });

  after(async () => {
    server.Server.closeAllConnections();
    await new Promise<void>((resolve) => server.Server.close(() => resolve()));
    await app.dispose();
  });

  it('is absent, as an absent number is, in the query, a header, a cookie and a body field', async () => {
    const absent = [
      req().get('absent-bigint/query'),
      req().get('absent-bigint/query?n='),
      req().get('absent-bigint/header'),
      req().get('absent-bigint/cookie').set('Cookie', 'n='),
      req().post('absent-bigint/body').send({ note: 'x' }),
      req().post('absent-bigint/body').send({ n: null, note: 'x' }),
    ];

    for (const pending of absent) {
      const res = await pending.set('Accept', 'application/json');
      expect(res.status, res.text).to.eq(200);
      expect((res.body as { n: string }).n).to.eq('absent');
    }
  });

  it('still reads a sent value, a large one as a string', async () => {
    const query = await req().get('absent-bigint/query?n=12345678901234567890').set('Accept', 'application/json');
    expect(query.body).to.deep.eq({ n: '12345678901234567890' });

    const body = await req().post('absent-bigint/body').send({ n: '12345678901234567890', note: 'x' }).set('Accept', 'application/json');
    expect(body.body).to.deep.eq({ n: '12345678901234567890', note: 'x' });
  });

  it('still refuses a value that is no integer', async () => {
    const res = await req().get('absent-bigint/query?n=1.5').set('Accept', 'application/json');
    expect(res.status, res.text).to.eq(400);
    expect(res.text).to.contain("Argument 'n' is not a valid integer");
  });

  it('still refuses an absent { required: true } bigint as missing', async () => {
    const res = await req().get('absent-bigint/required').set('Accept', 'application/json');
    expect(res.status, res.text).to.eq(400);
    expect(res.text).to.contain("Parameter 'n' is required");
  });
});
