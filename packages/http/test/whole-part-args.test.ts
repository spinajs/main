import 'mocha';
import { expect } from 'chai';
import type { Class } from '@spinajs/di';
import { Intl } from '@spinajs/intl';
import { Schema } from '@spinajs/validation';
import type { TestApp } from '@spinajs/testing';

import { httpApp, req } from './common.js';
import { ArgInputFilter, BaseController, BasePath, BodyField, Controllers, Get, HeadersField, HttpServer, Ok, ParamField, Post, QueryField } from '../src/index.js';
import type { IRouteParameter } from '../src/index.js';

class CopyingDto {
  constructor(data: object) {
    Object.assign(this, data);
  }
}

@Schema({
  type: 'object',
  properties: { limit: { type: 'integer', minimum: 1 }, tags: { type: 'array', items: { type: 'string' } } },
  required: ['limit'],
  additionalProperties: false,
})
class ListQuery extends CopyingDto {
  public limit: number;
  public tags?: string[];
}

@Schema({ type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] })
class ItemPath extends CopyingDto {
  public id: number;
}

@Schema({ type: 'object', properties: { 'x-tenant': { type: 'string', pattern: '^[a-z]+$' } }, required: ['x-tenant'] })
class TenantHeaders extends CopyingDto {
  public 'x-tenant': string;
}

@Schema({ type: 'object', properties: { name: { type: 'string', minLength: 2 } }, required: ['name'], additionalProperties: false })
class ItemBody extends CopyingDto {
  public name: string;
}

class PlainBody {
  public name: string;
}

// Registered by this suite only, so the controller counts of the dir-scanned suites stay as they are.
@BasePath('params/whole')
class WholePartParams extends BaseController {
  @Get('query')
  public query(@QueryField() query: ListQuery) {
    return new Ok({ typed: query instanceof ListQuery, value: query });
  }

  @Get('path/:id')
  public path(@ParamField() params: ItemPath) {
    return new Ok({ typed: params instanceof ItemPath, value: params });
  }

  @Get('headers')
  public headers(@HeadersField() headers: TenantHeaders) {
    return new Ok({ typed: headers instanceof TenantHeaders, value: headers['x-tenant'] });
  }

  @Post('body')
  public body(@BodyField() body: ItemBody) {
    return new Ok({ typed: body instanceof ItemBody, value: body ?? 'absent' });
  }

  @Post('plain')
  public plain(@BodyField() body: PlainBody) {
    return new Ok({ value: body ?? 'absent' });
  }

  @Post('required')
  public required(@BodyField({ required: true }) body: ItemBody) {
    return new Ok({ value: body });
  }

  @Post('required-plain')
  public requiredPlain(@BodyField({ required: true }) body: PlainBody) {
    return new Ok({ value: body });
  }
}

const CONTROLLERS: Class<BaseController>[] = [WholePartParams];

const filtered: string[] = [];

/** Drops `secret` from every object it gets. */
class SecretFilter extends ArgInputFilter {
  public filter(input: unknown, parameter: IRouteParameter): unknown {
    filtered.push(parameter.Name);
    const { secret: _secret, ...rest } = input as Record<string, unknown>;
    return rest;
  }
}

interface Reply {
  status: number;
  body: { typed?: boolean; value?: unknown };
}

describe('Arguments that take a whole request part', function () {
  this.timeout(30000);

  let app: TestApp;

  const get = async (path: string, headers: Record<string, string> = {}): Promise<Reply> => req().get(`params/whole/${path}`).set(headers);
  const post = async (path: string, body?: object): Promise<Reply> => req().post(`params/whole/${path}`).send(body);

  before(async () => {
    app = await httpApp({
      register: (c) => {
        c.register(SecretFilter).as(ArgInputFilter);
        for (const type of CONTROLLERS) c.register(type).as(BaseController);
      },
      resolve: [Intl, Controllers],
    });
    await (await app.resolve(HttpServer)).start();
  });

  after(async () => {
    await app.dispose();
  });

  beforeEach(() => {
    filtered.length = 0;
  });

  it('@BodyField({ required: true }) refuses a request without a body, for a class with and without a @Schema', async () => {
    expect((await post('required')).status).to.eq(400);
    expect((await post('required-plain')).status).to.eq(400);

    expect((await post('required', { name: 'ab' })).body.value).to.deep.eq({ name: 'ab' });
    expect((await post('required-plain', { name: 'a' })).body.value).to.deep.eq({ name: 'a' });
  });

  it('@BodyField() without the option still hands a missing body over', async () => {
    const typed = await post('body');
    const plain = await post('plain');

    expect([typed.status, typed.body.value, plain.status, plain.body.value]).to.deep.eq([200, 'absent', 200, 'absent']);
  });

  it('@BodyField() runs the input filters once, before the check, for a class with and without a @Schema', async () => {
    const typed = await post('body', { name: 'ab', secret: 'x' });
    expect([typed.status, typed.body.value]).to.deep.eq([200, { name: 'ab' }]);
    expect(filtered).to.deep.eq(['body']);

    filtered.length = 0;
    const plain = await post('plain', { name: 'ab', secret: 'x' });
    expect([plain.status, plain.body.value]).to.deep.eq([200, { name: 'ab' }]);
    expect(filtered).to.deep.eq(['body']);
  });

  it('@BodyField() checks the body against the @Schema of its class and gives an instance', async () => {
    expect((await post('body', { name: 'ab' })).body).to.deep.eq({ typed: true, value: { name: 'ab' } });
    expect((await post('body', { name: 'a' })).status).to.eq(400);
    expect((await post('body', { name: 'ab', other: 1 })).status).to.eq(400);
  });

  it('@QueryField() checks and types the query, and no input filter reads it', async () => {
    const res = await get('query?limit=5&tags=a&tags=b');
    expect(res.body).to.deep.eq({ typed: true, value: { limit: 5, tags: ['a', 'b'] } });
    expect(filtered).to.deep.eq([]);

    for (const bad of ['query', 'query?limit=0', 'query?limit=x', 'query?limit=5&other=1', 'query?limit=5&tags=a']) {
      expect((await get(bad)).status, bad).to.eq(400);
    }
  });

  it('@ParamField() and @HeadersField() check and type theirs', async () => {
    expect((await get('path/7')).body).to.deep.eq({ typed: true, value: { id: 7 } });
    expect((await get('path/x')).status).to.eq(400);

    expect((await get('headers', { 'x-tenant': 'north' })).body).to.deep.eq({ typed: true, value: 'north' });
    expect((await get('headers', { 'x-tenant': 'North 1' })).status).to.eq(400);
    expect((await get('headers')).status).to.eq(400);
  });
});
