import 'mocha';
import '@spinajs/log';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { IdempotencyService } from '@spinajs/idempotency';
import { createTestApp } from '@spinajs/testing';

import { TenantDataPart, runInTenant } from '../src/index.js';
import { TenantIdempotencyPart } from '../src/idempotency.js';

const acme = (state: 'active' | 'deleting') => ({ tenant: { id: 'acme', slug: 'acme-inc', name: 'Acme', state, domains: [], settings: {} }, keep: [] });

describe('the idempotency part of a deletion', () => {
  it('is registered by importing @spinajs/tenancy/idempotency and names that import', async () => {
    const parts: unknown = await DI.resolve(Array.ofType(TenantDataPart));
    const part = Array.isArray(parts) ? parts.find((p: unknown) => p instanceof TenantIdempotencyPart) : undefined;
    expect(part).to.be.instanceOf(TenantIdempotencyPart);
    expect(part).to.include({ name: 'idempotency', order: 910, module: '@spinajs/tenancy/idempotency' });
    expect(Object.prototype.hasOwnProperty.call(TenantIdempotencyPart.prototype, 'sweep')).to.eq(true);
  });

  it('refuses a tenant that is not deleting', async () => {
    const refused: unknown = await runInTenant('acme', () => new TenantIdempotencyPart().purge(acme('active'))).then(() => undefined, (err: unknown) => err);
    expect(refused).to.be.instanceOf(InvalidOperation).with.property('message').that.contains('the idempotency records of tenant "acme" are removed only while it is deleting');
  });

  it("removes the deleting tenant's records and counts them", async function () {
    this.timeout(30_000);
    const app = await createTestApp({
      config: {
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '{message}' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
        idempotency: { store: 'MemoryIdempotencyStore' },
      },
    });
    try {
      const service = await app.resolve(IdempotencyService);
      const reply = { ttl: '1h', toReply: (n: number) => ({ kind: 'n', body: n }), fromReply: (r: { body: unknown }) => Number(r.body) };
      const claim = (parts: string[], key: string) => service.run({ namespace: 'test', parts }, key, () => Promise.resolve(1), reply);
      for (const parts of [['tenant:acme'], ['tenant:globex']]) await claim(parts, 'k');

      const part = new TenantIdempotencyPart();
      await runInTenant('acme', () => part.purge(acme('deleting')));
      expect(await service.forgetTenant('acme')).to.eq(0);
      await claim(['tenant:acme'], 'late');
      expect(await runInTenant('acme', () => part.sweep(acme('deleting')))).to.eq(1);
      expect(await service.forgetTenant('globex')).to.eq(1);
    } finally {
      await app.dispose();
    }
  });
});
