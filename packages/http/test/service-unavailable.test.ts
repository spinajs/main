import 'mocha';
import { expect } from 'chai';
import { Intl } from '@spinajs/intl';
import type { TestApp } from '@spinajs/testing';

import { httpApp, req } from './common.js';
import { BaseController, BasePath, Controllers, Get, HttpServer, Ok, ServiceUnavailable } from '../src/index.js';

interface IState {
  status: string;
  message?: string;
}

@BasePath('service-unavailable')
class ServiceUnavailableController extends BaseController {
  @Get()
  public report(): Ok<IState> {
    return new ServiceUnavailable({ status: 'down' });
  }

  @Get()
  public explained(): Ok<IState> {
    return new ServiceUnavailable({ status: 'down', message: 'back at noon' });
  }
}

describe('ServiceUnavailable', function () {
  this.timeout(15000);

  let app: TestApp | undefined;

  before(async () => {
    app = await httpApp({
      register: (c) => c.register(ServiceUnavailableController).as(BaseController),
      resolve: [Intl, Controllers],
    });
    await (await app.resolve(HttpServer)).start();
  });

  after(async () => {
    await app?.dispose();
  });

  it('answers 503 with the body as given', async () => {
    const res = await req().get('service-unavailable/report').set('Accept', 'application/json');

    expect(res.status).to.eq(503);
    expect(res.body).to.deep.eq({ status: 'down' });
  });

  it('answers a browser 503 with its page, with or without a message in the body', async () => {
    const plain = await req().get('service-unavailable/report').set('Accept', 'text/html');
    const explained = await req().get('service-unavailable/explained').set('Accept', 'text/html');

    for (const res of [plain, explained]) {
      expect(res.status).to.eq(503);
      expect(res.text).to.contain('503 - Service unavailable');
    }
    expect(explained.text).to.contain('back at noon');
  });
});
