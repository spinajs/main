import 'mocha';
import { expect } from 'chai';
import type { IContainer } from '@spinajs/di';
import { idempotencyKey } from '@spinajs/idempotency';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { IdempotencyScopePart, MemoryThrottleStore, RateLimitMiddleware, ThrottleStore, resolveIdempotentOptions } from '../src/index.js';
import type { IRoute, Request } from '../src/index.js';
import { IdempotencyMiddleware } from '../src/idempotency/middleware.js';
import { HTTP_CONFIGURATION_SCHEMA } from '../src/schemas/http.configuration.js';

abstract class FieldPart extends IdempotencyScopePart {
  protected abstract readonly kind: string;

  public partOf(store: object): string | undefined {
    const value: unknown = Reflect.get(store, this.kind);
    return typeof value === 'string' ? `${this.kind}:${value}` : undefined;
  }
}

class TenantPart extends FieldPart {
  protected readonly kind = 'tenant';
}

class RegionPart extends FieldPart {
  protected readonly kind = 'region';
}

class ScopedIdempotency extends IdempotencyMiddleware {
  public storeKey(storage: Record<string, unknown>): string {
    return idempotencyKey(this.keyScope({ storage } as unknown as Request, 'http:POST /orders', 'user:u1'), 'k');
  }
}

describe('IdempotencyScopePart registered in a parent and in a child container', () => {
  let app: TestApp;
  let child: IContainer;

  beforeEach(async () => {
    app = await createTestApp({
      scope: 'child',
      bootstrap: false,
      schemas: [HTTP_CONFIGURATION_SCHEMA],
      config: {},
      register: (container) => {
        container.register(MemoryThrottleStore).as(ThrottleStore);
        container.register(TenantPart).as(IdempotencyScopePart);
      },
    });
    child = app.container.child();
    child.register(RegionPart).as(IdempotencyScopePart);
  });

  afterEach(() => app.dispose());

  it('@Idempotent keeps the keys of two tenants, and of two regions, apart', async () => {
    const idempotency = await child.resolve(ScopedIdempotency, [resolveIdempotentOptions()]);
    const key = (tenant: string, region: string) => idempotency.storeKey({ tenant, region });

    expect(key('acme', 'eu')).to.not.equal(key('globex', 'eu'));
    expect(key('acme', 'eu')).to.not.equal(key('acme', 'us'));
  });

  it('@RateLimit counts two tenants apart', async () => {
    const limit = await child.resolve(RateLimitMiddleware, [{ limit: 1, windowSeconds: 60 }]);
    limit.onRegister({ Type: 'post', Method: 'orders' } as unknown as IRoute, '/orders');
    const send = async (tenant: string) => (await limit.onBefore({ req: {} as never, res: {} as never, storage: { realIp: '1.2.3.4', tenant, region: 'eu' } as never }))?.statusCode ?? 'passed';

    expect(await send('acme')).to.equal('passed');
    expect(await send('globex')).to.equal('passed');
    expect(await send('acme')).to.equal(429);
  });
});
