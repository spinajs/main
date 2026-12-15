import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';

import { DecisionLogReader } from '@spinajs/authz';
import type { DecisionRecord } from '@spinajs/authz';
import { DbDecisionLog } from '@spinajs/authz-orm/audit';
import { NotSupported } from '@spinajs/exceptions';
import { MigrationTransactionMode } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { runAcrossTenants, runInTenant } from '@spinajs/tenancy';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import '@spinajs/log';
import '@spinajs/orm-sqlite';

import '../../src/index.js';
import { SRC_MIGRATION_DIRS } from '../support/migrations.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '{message}' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };
const SQLITE = { Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite', Migration: { Table: 'orm_migrations', Transaction: { Mode: MigrationTransactionMode.PerMigration } } };

const record = (n: number, tenant: string | undefined): DecisionRecord => ({
  id: `0193a000-0000-7000-8000-${String(n).padStart(12, '0')}`,
  at: `2026-12-01T10:00:0${n}.000Z`,
  domain: 'root',
  principal: 'user:alice',
  permission: 'doc:read',
  resource: { type: 'doc', id: `d${n}` },
  allowed: false,
  reason: 'no_access',
  cached: false,
  policyHash: 'unknown',
  modelVersions: {},
  inputsHash: 'a'.repeat(64),
  ...(tenant === undefined ? {} : { tenant }),
});

// t2's row is one every read below would return without the confinement; null is logged outside any scope, '*' across tenants.
const rows = [record(1, 't1'), record(2, 't2'), record(3, undefined), record(4, '*')];
const window = { from: new Date('2026-12-01T00:00:00.000Z'), to: new Date('2026-12-01T23:59:59.999Z') };
const ids = (records: readonly DecisionRecord[]): string[] => records.map((r) => r.id);

describe('DbDecisionLogReader under TenantScopeMiddleware', function () {
  this.timeout(60_000);

  let app: TestApp;
  let reader: DecisionLogReader;

  before(async () => {
    app = await createTestApp({
      config: { logger: SILENT, system: { dirs: SRC_MIGRATION_DIRS }, db: { DefaultConnection: 'sqlite', Connections: [SQLITE], Aliases: { tenancy: 'default', 'authz-audit': 'default' } } },
    });
    try {
      await migrateTestDatabase(app.container);
    } catch (err) {
      await app.dispose();
      throw err;
    }
    await new DbDecisionLog().write(rows);
    reader = await app.resolve(DecisionLogReader);
  });

  after(async () => {
    await app?.dispose();
  });

  it("inside t1, list returns t1's record only", async () => {
    expect(ids(await runInTenant('t1', () => reader.list({ ...window, limit: 10 })))).to.deep.eq([rows[0].id]);
  });

  it("inside t1, summary counts t1's record only", async () => {
    expect(await runInTenant('t1', () => reader.summary(window))).to.deep.eq({ total: 1, denied: 1, byPermission: { 'doc:read': { allowed: 0, denied: 1 } } });
  });

  it('inside t1, allScopes is refused before it reads', async () => {
    await expect(runInTenant('t1', () => reader.list({ ...window, limit: 10, allScopes: true }))).to.be.rejectedWith(NotSupported, 'DecisionLogReader reads or changes the rows of every tenant');
    await expect(runInTenant('t1', () => reader.summary({ ...window, allScopes: true }))).to.be.rejectedWith(NotSupported, 'DecisionLogReader reads or changes the rows of every tenant');
  });

  it('across all tenants, allScopes returns every record', async () => {
    expect(ids(await runAcrossTenants('report', () => reader.list({ ...window, limit: 10, allScopes: true })))).to.deep.eq(ids(rows));
    expect((await runAcrossTenants('report', () => reader.summary({ ...window, allScopes: true }))).total).to.eq(4);
  });

  it('across all tenants and outside any scope, a read without allScopes also sees every record', async () => {
    expect(ids(await runAcrossTenants('report', () => reader.list({ ...window, limit: 10 })))).to.deep.eq(ids(rows));
    expect(ids(await reader.list({ ...window, limit: 10 }))).to.deep.eq(ids(rows));
  });
});
