import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';

import { DecisionLogReader } from '@spinajs/authz';
import type { DecisionRecord } from '@spinajs/authz';
import { AUDIT_CONNECTION, AuthzDecisionLogFacts_2026_11_06_00_00_00, AuthzDecisionLogTenant_2026_11_26_00_00_00, AuthzDecisionLog_2026_11_04_00_00_00, DbDecisionLog } from '@spinajs/authz-orm/audit';
import { DI } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import type { Orm, OrmDriver } from '@spinajs/orm';
import { runAcrossTenants, runInTenant } from '@spinajs/tenancy';

import { authzStack } from './support/stack.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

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

  let orm: Orm;
  let driver: OrmDriver;
  let reader: DecisionLogReader;
  const migrations = [new AuthzDecisionLog_2026_11_04_00_00_00(), new AuthzDecisionLogFacts_2026_11_06_00_00_00(), new AuthzDecisionLogTenant_2026_11_26_00_00_00()];

  // The suites of this folder share one stack per process; the log gets its connection and table on it, as authz-orm's tests do.
  before(async () => {
    ({ orm } = await authzStack());
    const sqlite = orm.Connections.get('sqlite');
    if (!sqlite) throw new Error('no sqlite connection');
    driver = sqlite;
    orm.Connections.set(AUDIT_CONNECTION, driver);
    await migrations[0].down(driver);
    for (const m of migrations) await m.up(driver);
    await orm.reloadTableInfo();
    await new DbDecisionLog().write(rows);
    reader = await DI.resolve(DecisionLogReader);
  });

  after(async () => {
    if (!driver) return;
    await migrations[0].down(driver);
    orm.Connections.delete(AUDIT_CONNECTION);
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
