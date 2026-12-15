import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { MigrationTransactionMode } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import '@spinajs/orm-sqlite';
import { createTestApp } from '@spinajs/testing';
import { WorkflowInstanceModel } from '@spinajs/workflow';

import { TenantDataPart, runInTenant } from '../src/index.js';
import { TenantWorkflowPart } from '../src/workflow.js';

const acme = (state: 'active' | 'deleting') => ({ tenant: { id: 'acme', slug: 'acme-co', name: 'Acme', state, domains: [], settings: {} }, keep: [] });
const sqlite = (name: string) => ({ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: name, Migration: { Table: 'orm_migrations', Transaction: { Mode: MigrationTransactionMode.PerMigration } } });
const seedInstance = (Id: string, Tenant: string) =>
  WorkflowInstanceModel.create({ Id, Tenant, Workflow: 'test', Version: 1, Status: 'running', Attempt: 0, ClaimEpoch: 0, CancelRequested: false, CreatedAt: 0, UpdatedAt: 0 });

describe('the workflow part of a deletion', () => {
  it('is registered by importing @spinajs/tenancy/workflow and names that import', async () => {
    const parts: unknown = await DI.resolve(Array.ofType(TenantDataPart));
    const part: unknown = Array.isArray(parts) ? parts.find((p: unknown) => p instanceof TenantWorkflowPart) : undefined;
    expect(part).to.be.instanceOf(TenantWorkflowPart);
    expect(part).to.include({ name: 'workflow', order: 30, module: '@spinajs/tenancy/workflow' });
    expect(Object.prototype.hasOwnProperty.call(TenantWorkflowPart.prototype, 'sweep')).to.eq(true);
  });

  it('refuses a tenant that is not deleting', async () => {
    const refused: unknown = await runInTenant('acme', () => new TenantWorkflowPart().purge(acme('active'))).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(refused).to.be.instanceOf(InvalidOperation).with.property('message').that.contains('are removed only while it is deleting');
  });

  it('sweeps the instances of the deleting tenant and answers how many, leaving another tenant alone', async function () {
    this.timeout(20000);
    const app = await createTestApp({
      bootstrap: false,
      config: {
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '{message}' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
        db: { DefaultConnection: 'sqlite', Connections: [sqlite('sqlite'), sqlite('queue')], Aliases: { workflow: 'sqlite' } },
      },
    });
    try {
      await migrateTestDatabase();
      await seedInstance('wf-acme', 'acme');
      await seedInstance('wf-globex', 'globex');
      expect(await runInTenant('acme', () => new TenantWorkflowPart().sweep(acme('deleting')))).to.eq(1);
      expect((await WorkflowInstanceModel.all()).map((row) => row.Id)).to.deep.eq(['wf-globex']);
    } finally {
      await app.dispose();
    }
  });
});
