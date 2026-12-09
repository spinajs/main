import 'mocha';
import { expect } from 'chai';
import type { Class } from '@spinajs/di';
import { Intl } from '@spinajs/intl';
import type { TestApp } from '@spinajs/testing';

import { httpApp, req, TestConfiguration } from './common.js';
import { BaseController, BasePath, Body, Controllers, FromBody, HttpServer, Ok, ParameterType, Post } from '../src/index.js';

@BasePath('lone-primitive-body')
class LonePrimitiveBodyController extends BaseController {
  @Post('text')
  public text(@Body() name: string) {
    return new Ok({ name: name ?? 'absent' });
  }

  @Post('count')
  public count(@Body() count: number) {
    return new Ok({ count: count ?? 'absent' });
  }

  @Post('flag')
  public flag(@Body() flag: boolean) {
    return new Ok({ flag: flag ?? 'absent' });
  }

  @Post('big')
  public big(@Body() big: bigint) {
    return new Ok({ big: big.toString() });
  }

  @Post('required')
  public required(@Body({ required: true }) name: string) {
    return new Ok({ name });
  }
}

class LonePrimitiveBodyConfiguration extends TestConfiguration {}

const CONTROLLERS: Class<BaseController>[] = [LonePrimitiveBodyController];

describe('The only @Body() of a primitive type', function () {
  this.timeout(30000);

  let app: TestApp;
  let server: HttpServer;

  before(async () => {
    app = await httpApp({
      configuration: LonePrimitiveBodyConfiguration,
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

  it('is read as one value, like a date', () => {
    for (const RuntimeType of [String, Number, Boolean, BigInt]) {
      expect(new FromBody().readsValue({ Index: 0, Type: ParameterType.FromBody, Name: 'v', RuntimeType }), RuntimeType.name).to.eq(true);
    }
  });

  it('reads the key of its name', async () => {
    const sent: [string, Record<string, unknown>, unknown][] = [
      ['text', { name: 'Ada' }, 'Ada'],
      ['count', { count: 3 }, 3],
      ['flag', { flag: true }, true],
    ];

    for (const [path, body, expected] of sent) {
      const res = await req().post(`lone-primitive-body/${path}`).send(body).set('Accept', 'application/json');
      expect(res.status, res.text).to.eq(200);
      expect(res.body).to.deep.eq({ [path === 'text' ? 'name' : path]: expected });
    }
  });

  it('is absent when the body lacks its key, instead of receiving the whole body', async () => {
    // An absent boolean reads false, as it does in every request part.
    const absent: [string, unknown][] = [
      ['text', 'absent'],
      ['count', 'absent'],
      ['flag', false],
    ];

    for (const [path, expected] of absent) {
      const res = await req().post(`lone-primitive-body/${path}`).send({ other: 'Ada' }).set('Accept', 'application/json');
      expect(res.status, `${path}: ${res.text}`).to.eq(200);
      expect(Object.values(res.body as Record<string, unknown>), path).to.deep.eq([expected]);
    }
  });

  it('reads a bigint sent as a JSON string from its key, and refuses a body without it as for the query', async () => {
    const sent = await req().post('lone-primitive-body/big').send({ big: '12345678901234567890' }).set('Accept', 'application/json');
    expect(sent.status, sent.text).to.eq(200);
    expect(sent.body).to.deep.eq({ big: '12345678901234567890' });

    const missing = await req().post('lone-primitive-body/big').send({ other: '1' }).set('Accept', 'application/json');
    expect(missing.status, missing.text).to.eq(400);
    expect(missing.text).to.contain("Argument 'big' is not a valid integer");
  });

  it('refuses a @Body({ required: true }) primitive when the body lacks its key', async () => {
    const res = await req().post('lone-primitive-body/required').send({ other: 'Ada' }).set('Accept', 'application/json');
    expect(res.status, res.text).to.eq(400);
    expect(res.text).to.contain("Parameter 'name' is required");
  });
});
