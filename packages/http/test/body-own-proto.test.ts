import 'mocha';
import { expect } from 'chai';
import { Intl } from '@spinajs/intl';
import { Schema } from '@spinajs/validation';
import type { TestApp } from '@spinajs/testing';

import { httpApp, req, TestConfiguration } from './common.js';
import { BaseController, BasePath, Body, BodyField, Controllers, HttpServer, Ok, Post } from '../src/index.js';

const MERGE_PATCH = 'application/merge-patch+json';

@Schema({ type: 'object', properties: { name: { type: 'string' } } })
class OpenInput {
  public name?: string;

  constructor(data: Partial<OpenInput>) {
    Object.assign(this, data);
  }
}

const reached: unknown[] = [];

@BasePath('own-proto')
class OwnProtoController extends BaseController {
  @Post()
  public dto(@Body() input: OpenInput) {
    reached.push(input);
    return new Ok({ dto: input instanceof OpenInput });
  }

  @Post()
  public field(@BodyField() body: unknown) {
    reached.push(body);
    return new Ok({ body });
  }

  @Post('limited/field')
  public limited(@BodyField() body: unknown) {
    return this.field(body);
  }
}

class Configuration extends TestConfiguration {
  public async load(): Promise<void> {
    await super.load();
    const { http } = this.Config as { http: Record<string, unknown> };
    http.bodyLimits = [{ path: '/own-proto/limited', limit: '1kb' }];
    http.bodyParsers = { json: { type: ['application/json', MERGE_PATCH] } };
  }
}

describe('A JSON body with an own key __proto__', function () {
  this.timeout(15000);

  let app: TestApp;

  before(async () => {
    app = await httpApp({
      configuration: Configuration,
      register: (c) => {
        c.register(OwnProtoController).as(BaseController);
      },
      resolve: [Intl, Controllers],
    });
    await (await app.resolve(HttpServer)).start();
  });

  after(async () => {
    await app.dispose();
  });

  beforeEach(() => {
    reached.length = 0;
  });

  // Strings are sent as they are; an object literal could not hold the key.
  const post = (path: string, body: string | Buffer, type = 'application/json') =>
    req().post(`own-proto/${path}`).set('Accept', 'application/json').set('Content-Type', type).serialize((b: unknown) => b as string).send(body);

  const refused: Array<[string, string, string | Buffer, string?]> = [
    ['in a @Body() class', 'dto', '{"name":"a","__proto__":{"extra":1}}'],
    ['in @BodyField()', 'field', '{"__proto__":{"extra":1}}'],
    ['in a nested object', 'field', '{"a":{"b":{"__proto__":null}}}'],
    ['in an object of an array', 'field', '[1,[{"__proto__":1}]]'],
    ['with escaped characters', 'field', '{"\\u005f_pr\\u006Fto__":{}}'],
    ['in a deeply nested array', 'field', `${'['.repeat(50_000)}{"__proto__":{}}${']'.repeat(50_000)}`],
    ['in UTF-16', 'field', Buffer.from('{"__proto__":{}}', 'utf16le'), 'application/json; charset=utf-16le'],
    ['in another type of http.bodyParsers.json.type', 'field', '{"__proto__":{}}', MERGE_PATCH],
    ['under a path of http.bodyLimits', 'limited/field', '{"__proto__":{}}'],
  ];

  for (const [where, path, body, type] of refused) {
    it(`answers 400 to the key ${where}`, async () => {
      const res = await post(path, body, type);

      expect(res.status).to.eq(400);
      expect(reached).to.deep.eq([]);
    });
  }

  it('accepts the text __proto__ as a value and inside a longer key', async () => {
    const body = { note: '{"__proto__": 1}', my__proto__: '__proto__' };
    const res = await post('field', JSON.stringify(body).replace('my_', 'my\\u005f'));

    expect(res.status).to.eq(200);
    expect(reached).to.deep.eq([body]);
  });

  it('accepts the keys constructor and prototype', async () => {
    const res = await post('dto', '{"constructor":{"prototype":{"extra":1}},"prototype":{"extra":1}}');

    expect(res.status).to.eq(200);
    expect(res.body).to.deep.eq({ dto: true });
    expect(({} as { extra?: unknown }).extra).to.eq(undefined);
  });
});
