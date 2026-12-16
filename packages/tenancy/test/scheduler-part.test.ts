import 'mocha';
import { expect } from 'chai';
import { randomUUID } from 'node:crypto';
import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { MigrationTransactionMode } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import '@spinajs/orm-sqlite';
import { RunModel, ScheduleModel } from '@spinajs/scheduler';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { TenantDataPart, runInTenant } from '../src/index.js';
import type { TenantDataPartContext } from '../src/index.js';
import { TenantSchedulerPart } from '../src/scheduler.js';

const acme = (state: 'active' | 'deleting'): TenantDataPartContext => ({ tenant: { id: 't-acme', slug: 'acme', name: 'Acme', state, domains: [], settings: {} }, keep: [] });
const sqlite = (name: string) => ({ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: name, Migration: { Table: 'orm_migrations', Transaction: { Mode: MigrationTransactionMode.PerMigration } } });

const instance = (tenant: string): Promise<ScheduleModel> =>
  ScheduleModel.create({ Name: 'report', Tenant: tenant, Definition: {}, DefinitionHash: 'h', NextRunAt: null, Paused: false, HardPaused: false, ConsecutiveFailures: 0, Orphaned: false, UpdatedAt: 0 });
const queued = (tenant: string): Promise<RunModel> =>
  RunModel.create({ Id: randomUUID(), Schedule: 'report', Tenant: tenant, Trigger: 'manual', Status: 'queued', Attempt: 1, MaxAttempts: 1, CreatedAt: 0, Progress: 0, CancelRequested: false, Forced: false });

describe('the scheduler part of a deletion', function () {
  this.timeout(20_000);

  it('is registered by importing @spinajs/tenancy/scheduler and names that import', async () => {
    const parts: unknown = await DI.resolve(Array.ofType(TenantDataPart));
    const part = Array.isArray(parts) ? parts.find((p: unknown) => p instanceof TenantSchedulerPart) : undefined;
    expect(part).to.be.instanceOf(TenantSchedulerPart);
    expect(part).to.include({ name: 'scheduler', order: 20, module: '@spinajs/tenancy/scheduler' });
  });

  it('refuses a tenant that is not deleting', async () => {
    const refused: unknown = await runInTenant('t-acme', () => new TenantSchedulerPart().purge(acme('active'))).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(refused).to.be.instanceOf(InvalidOperation);
  });

  describe('on a database', () => {
    let app: TestApp;

    beforeEach(async () => {
      app = await createTestApp({
        bootstrap: false,
        config: {
          logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '{message}' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
          db: { DefaultConnection: 'sqlite', Connections: [sqlite('sqlite'), sqlite('queue')] },
        },
      });
      await migrateTestDatabase();
    });

    afterEach(() => app.dispose());

    it('removes the instances and runs of the deleting tenant and answers how many, leaving another tenant', async () => {
      for (const tenant of ['t-acme', 'globex']) {
        await instance(tenant);
        await queued(tenant);
      }
      const part = new TenantSchedulerPart();
      expect(await runInTenant('t-acme', () => part.sweep(acme('deleting')))).to.eq(2);
      expect(await runInTenant('t-acme', () => part.sweep(acme('deleting')))).to.eq(0);
      expect((await ScheduleModel.all()).map((s) => s.Tenant)).to.deep.eq(['globex']);
      expect((await RunModel.all()).map((r) => r.Tenant)).to.deep.eq(['globex']);
    });

    it('purges inside the tenant, and refuses a sweep from another tenant', async () => {
      await instance('t-acme');
      const refused: unknown = await runInTenant('globex', () => new TenantSchedulerPart().sweep(acme('deleting'))).then(
        () => undefined,
        (err: unknown) => err,
      );
      expect(refused).to.be.instanceOf(InvalidOperation);
      expect(await ScheduleModel.all()).to.have.length(1);
      await runInTenant('t-acme', () => new TenantSchedulerPart().purge(acme('deleting')));
      expect(await ScheduleModel.all()).to.deep.eq([]);
    });
  });
});
