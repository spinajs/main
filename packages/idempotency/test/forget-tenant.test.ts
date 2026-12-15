import 'mocha';
import { expect } from 'chai';
import type { TestApp } from '@spinajs/testing';

import { IdempotencyService } from '../src/index.js';
import { bootIdempotencyApp } from './support/app.js';

const reply = { ttl: '1h', toReply: (n: number) => ({ kind: 'n', body: n }), fromReply: (r: { body: unknown }) => Number(r.body) };

for (const store of ['MemoryIdempotencyStore', 'OrmIdempotencyStore']) {
  describe(`the idempotency records of a deleted tenant on ${store}`, function () {
    this.timeout(30_000);
    let app: TestApp;
    let service: IdempotencyService;

    beforeEach(async () => {
      app = await bootIdempotencyApp({ idempotency: { store, lease: '30s', sweepBatch: 2 } });
      service = await app.resolve(IdempotencyService);
    });

    afterEach(() => app.dispose());

    it('removes the records of the tenant, and keeps those of another tenant, of the all-tenants scope and of none', async () => {
      // the records of others first: a batch that picked them would remove nothing of acme and end the loop
      const scopes = [['tenant:globex'], ['tenant:*'], [], ['tenant:acme'], ['tenant:acme'], ['tenant:acme']];
      let n = 0;
      for (const parts of scopes) await service.run({ namespace: 'test', principal: 'user:1', parts }, `key-${n++}`, () => Promise.resolve(n), reply);

      expect(await service.forgetTenant('*')).to.eq(0);
      expect(await service.forgetTenant('acme')).to.eq(3);
      let calls = 0;
      const again = (parts: string[], key: string) => service.run({ namespace: 'test', principal: 'user:1', parts }, key, () => Promise.resolve(++calls), reply);
      expect((await again(['tenant:acme'], 'key-5')).replayed).to.eq(false);
      for (const [parts, key] of [[['tenant:globex'], 'key-0'], [['tenant:*'], 'key-1'], [[], 'key-2']] as const) expect((await again([...parts], key)).replayed).to.eq(true);
    });

    it('removes and counts on the next call a record claimed after the first: the final pass of a deletion', async () => {
      await service.run({ namespace: 'test', principal: 'user:1', parts: ['tenant:acme'] }, 'early', () => Promise.resolve(1), reply);
      expect(await service.forgetTenant('acme')).to.eq(1);
      // a request admitted before the suspension finishes its claim
      await service.run({ namespace: 'test', principal: 'user:1', parts: ['tenant:acme'] }, 'late', () => Promise.resolve(2), reply);
      expect(await service.forgetTenant('acme')).to.eq(1);
      expect(await service.forgetTenant('acme')).to.eq(0);
    });
  });
}
