import 'mocha';
import { expect } from 'chai';
import { Intl } from '@spinajs/intl';
import type { TestApp } from '@spinajs/testing';

import { httpApp, req } from './common.js';
import { BaseController, BasePath, Controllers, Get, HttpServer, Ok, Query } from '../src/index.js';

class Filter {
  public where: unknown;

  constructor(data: { where: string }) {
    this.where = JSON.parse(data.where);
  }
}

@BasePath('json-argument')
class JsonArgumentController extends BaseController {
  @Get()
  public find(@Query() filter: Filter) {
    return new Ok({ where: filter.where });
  }
}

describe('An argument sent as JSON text', function () {
  this.timeout(30000);

  let app: TestApp;

  before(async () => {
    app = await httpApp({ register: (c) => c.register(JsonArgumentController).as(BaseController), resolve: [Intl, Controllers] });
    await (await app.resolve(HttpServer)).start();
  });

  after(() => app.dispose());

  const find = (filter: string) => req().get('json-argument/find').query({ filter }).set('Accept', 'application/json');

  it('is parsed once and handed to the class', async () => {
    const res = await find(JSON.stringify({ where: '{"id":1}' }));
    expect(res.status, res.text).to.equal(200);
    expect(res.body).to.deep.equal({ where: { id: 1 } });
  });

  it('answers 400 when it is no JSON, and when the constructor of the class cannot parse a part of it', async () => {
    for (const filter of ['{"where":', JSON.stringify({ where: '{"id":' })]) {
      const res = await find(filter);
      expect(res.status, filter).to.equal(400);
    }
  });
});
