import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';

import { releaseHttpServer, req, TestConfiguration } from './common.js';
import { HttpServer, ServerMiddleware } from '../src/index.js';

const calls: string[] = [];

class UnorderedMiddleware extends ServerMiddleware {
  public onBefore(): void {
    calls.push('unordered');
  }
}

class LateMiddleware extends ServerMiddleware {
  constructor() {
    super();
    this.Order = 1;
  }

  public onBefore(): void {
    calls.push('late');
  }
}

class EarlyMiddleware extends ServerMiddleware {
  constructor() {
    super();
    this.Order = -10;
  }

  public onBefore(): void {
    calls.push('early');
  }
}

const probes = [UnorderedMiddleware, LateMiddleware, EarlyMiddleware];

describe('Server middleware without Order', function () {
  this.timeout(15000);

  before(async () => {
    DI.register(TestConfiguration).as(Configuration);
    for (const probe of probes) {
      DI.register(probe).as(ServerMiddleware);
    }
    await DI.resolve(Configuration);
    await (await DI.resolve<HttpServer>(HttpServer)).start();
  });

  after(async () => {
    await releaseHttpServer();
    for (const probe of probes) {
      DI.unregister(probe);
      DI.uncache(probe);
    }
    DI.uncache(ServerMiddleware);
  });

  it('defaults Order to 0', () => {
    expect(new UnorderedMiddleware().Order).to.eq(0);
  });

  it('runs between middlewares with a negative and a positive Order', async () => {
    await req().get('no-such-route');
    expect(calls).to.deep.eq(['early', 'unordered', 'late']);
  });
});
