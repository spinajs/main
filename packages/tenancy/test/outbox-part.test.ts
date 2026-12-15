import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { MigrationTransactionMode, Orm } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import '@spinajs/orm-sqlite';
import { OUTBOX_TABLE, OutboxStore, QueueHeaders, QueueMessageType } from '@spinajs/queue';
import type { IQueueMessage } from '@spinajs/queue';
import { DateTime } from 'luxon';

import { createTestApp } from '@spinajs/testing';

import { MemoryTenantRegistry, TenantDataPart, runInTenant, tenantRegistry } from '../src/index.js';
import { TenantOutboxPart, TenantQueueHook } from '../src/queue.js';

const acme = (state: 'active' | 'deleting') => ({ tenant: { id: 'acme', slug: 'acme', name: 'Acme', state, domains: [], settings: {} }, keep: [] });
const message = (tenant?: string): IQueueMessage => ({ Name: 'x', Type: QueueMessageType.Event, CreatedAt: DateTime.now(), Persistent: false, Priority: 0, ...(tenant === undefined ? {} : { Headers: { [QueueHeaders.Tenant]: tenant } }) });

describe('the outbox part of a deletion', () => {
  it('is registered by importing @spinajs/tenancy/queue and names that import', async () => {
    const parts: unknown = await DI.resolve(Array.ofType(TenantDataPart));
    const part = Array.isArray(parts) ? parts.find((p: unknown) => p instanceof TenantOutboxPart) : undefined;
    expect(part).to.be.instanceOf(TenantOutboxPart);
    expect(part).to.include({ name: 'outbox', order: 900, module: '@spinajs/tenancy/queue' });
    expect(Object.prototype.hasOwnProperty.call(TenantOutboxPart.prototype, 'sweep')).to.eq(true);
  });

  it('lets the outbox relay send no message of a deleting or deleted tenant, and every other one', async () => {
    const app = await createTestApp({ bootstrap: false, config: { tenancy: { registry: 'MemoryTenantRegistry' } } });
    try {
      const registry = (await tenantRegistry()).inner;
      if (!(registry instanceof MemoryTenantRegistry)) throw new Error('expected the memory registry');
      for (const [id, state] of [['acme', 'deleting'], ['gone', 'deleted'], ['paused', 'suspended'], ['globex', 'active']] as const) registry.add({ id, state });
      const hook = new TenantQueueHook();
      expect(await hook.beforeRelay(message('acme'))).to.eq(false);
      expect(await hook.beforeRelay(message('gone'))).to.eq(false);
      expect(await hook.beforeRelay(message('paused'))).to.eq(true);
      expect(await hook.beforeRelay(message('globex'))).to.eq(true);
      expect(await hook.beforeRelay(message('*:support%20ticket'))).to.eq(true);
      expect(await hook.beforeRelay(message())).to.eq(true);
    } finally {
      await app.dispose();
    }
  });

  it('refuses a tenant that is not deleting', async () => {
    const refused: unknown = await runInTenant('acme', () => new TenantOutboxPart().purge(acme('active'))).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(refused).to.be.instanceOf(InvalidOperation).with.property('message', 'tenancy: the outbox messages of tenant "acme" are removed only while it is deleting, inside its own scope');
  });

  it("sweeps the deleting tenant's outbox rows and no other", async () => {
    const sqlite = (name: string) => ({ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: name, Migration: { Table: 'orm_migrations', Transaction: { Mode: MigrationTransactionMode.PerMigration } } });
    const app = await createTestApp({
      bootstrap: false,
      config: {
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '{message}' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
        db: { DefaultConnection: 'sqlite', Connections: [sqlite('sqlite'), sqlite('queue')] },
        queue: { outbox: { enabled: true, relay: false, connections: ['sqlite'] } },
      },
    });
    try {
      await migrateTestDatabase();
      const driver = (await DI.resolve(Orm)).Connections.get('sqlite');
      if (!driver) throw new Error('expected the sqlite connection');
      const store = new OutboxStore(driver);
      for (const [id, tenant] of [['1', 'acme'], ['2', 'globex'], ['3', '*:acme'], ['4', undefined], ['5', 'acme']] as const) {
        const stored = { ...message(tenant), CreatedAt: DateTime.now().toISO() };
        await store.insert({ MessageId: id, Name: 'x', Type: QueueMessageType.Event, Message: JSON.stringify(stored), Status: 'pending', Attempts: 0, AvailableAt: 0, CreatedAt: 0, TraceParent: null, ClaimEpoch: 0 });
      }

      expect(await runInTenant('acme', () => new TenantOutboxPart().sweep(acme('deleting')))).to.eq(2);
      const left = await driver.select<Array<{ MessageId: string }>>().from(OUTBOX_TABLE).columns(['MessageId']).orderBy('Id');
      expect(left.map((row) => row.MessageId)).to.deep.eq(['2', '3', '4']);
    } finally {
      await app.dispose();
    }
  });

  it('matches the messages of the tenant only, never the cross-tenant scope', () => {
    const isAcme = TenantOutboxPart.isOf('acme');
    expect(isAcme(message('acme'))).to.eq(true);
    expect(isAcme(message('globex'))).to.eq(false);
    expect(isAcme(message('*:support%20ticket'))).to.eq(false);
    expect(isAcme(message())).to.eq(false);
  });
});
