import 'mocha';
import { expect } from 'chai';
import { BaseController, BasePath, Get, IdempotencyScopePart, Ok } from '@spinajs/http';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { ResponseCache, ResponseCacheKeyPart } from '../src/index.js';
import { run, useServer } from './support/server.js';

/** The tenant of a test request, as tenancy-http's TenantIdempotencyScope gives it. */
class RootTenantPart extends IdempotencyScopePart {
  public partOf(store: object): string | undefined {
    const tenant: unknown = Reflect.get(store, 'TestTenant');
    return typeof tenant === 'string' ? `tenant:${tenant}` : undefined;
  }
}

class ChildScopePart extends IdempotencyScopePart {
  public partOf(): string {
    return 'region:eu';
  }
}

class ChildKeyPart extends ResponseCacheKeyPart {
  public partOf(): string {
    return 'build:1';
  }
}

@BasePath('child')
class ChildItems extends BaseController {
  @Get('list')
  @ResponseCache({ ttl: '1m', scope: 'tenant', sharedBecause: 'the test reply is the same for every caller of a tenant' })
  public list() {
    return new Ok({ run: run('child-list') });
  }
}

describe('@ResponseCache in a child container that adds key parts of its own', function () {
  this.timeout(60000);

  // a root app, because the controller scan of a child app reads the configuration of the root container
  let root: TestApp;
  before(async () => {
    root = await createTestApp({
      config: { system: { dirs: { controllers: [] } } },
      bootstrap: false,
      register: (c) => c.register(RootTenantPart).as(IdempotencyScopePart),
    });
  });

  const { get } = useServer([ChildItems], {
    register: (c) => {
      c.register(ChildScopePart).as(IdempotencyScopePart);
      c.register(ChildKeyPart).as(ResponseCacheKeyPart);
    },
    scope: 'child',
  });

  after(() => root.dispose());

  it('keeps the tenant part of the root container in the key', async () => {
    expect((await get('/child/list', { 'x-tenant': 't1' })).body).to.deep.eq({ run: 1 });
    expect((await get('/child/list', { 'x-tenant': 't2' })).body).to.deep.eq({ run: 2 });
    expect((await get('/child/list', { 'x-tenant': 't1' })).body).to.deep.eq({ run: 1 });
  });

  it('keeps the language part this package registers in the key', async () => {
    expect((await get('/child/list', { 'x-tenant': 't3', 'x-lang': 'en' })).body).to.deep.eq({ run: 1 });
    expect((await get('/child/list', { 'x-tenant': 't3', 'x-lang': 'pl' })).body).to.deep.eq({ run: 2 });
  });
});
