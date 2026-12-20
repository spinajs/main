import 'mocha';
import { expect } from 'chai';
import type { TestApp } from '@spinajs/testing';

import { httpApp, req } from './common.js';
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

  let app: TestApp | undefined;

  before(async () => {
    app = await httpApp({
      register: (c) => {
        for (const probe of probes) {
          c.register(probe).as(ServerMiddleware);
        }
      },
    });
    await (await app.resolve(HttpServer)).start();
  });

  after(async () => {
    await app?.dispose();
  });

  it('defaults Order to 0', () => {
    expect(new UnorderedMiddleware().Order).to.eq(0);
  });

  it('runs between middlewares with a negative and a positive Order', async () => {
    await req().get('no-such-route');
    expect(calls).to.deep.eq(['early', 'unordered', 'late']);
  });
});
