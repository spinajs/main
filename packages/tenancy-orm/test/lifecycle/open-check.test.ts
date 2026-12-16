import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import sinon from 'sinon';
import { QueryContext } from '@spinajs/orm';
import { TenantUnavailable, runInTenant } from '@spinajs/tenancy';

import { TenantLifecycle, TenantModel } from '../../src/index.js';
import { requireRow } from '../../src/lifecycle/record.js';
import { clearTenants, seedTenant } from '../support/tenants.js';
import { seedLifecycle } from './support/app.js';
import { bootSchemaApp } from './support/schema-app.js';
import type { SchemaApp } from './support/schema-app.js';
import { LcpDocument } from './support/schema-models.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

describe('a tenant connection opens only on the schema marked for its row', function () {
  this.timeout(120_000);
  let placed: SchemaApp;
  let lifecycle: TenantLifecycle;

  before(async () => {
    placed = await bootSchemaApp();
    lifecycle = await placed.app.resolve(TenantLifecycle);
  });

  after(async () => {
    await placed?.dispose();
  });

  beforeEach(async () => {
    await clearTenants();
  });

  afterEach(async () => {
    await placed.base.executeOnDb('DROP SCHEMA IF EXISTS t_acme, t_delta, t_eps, t_zeta, t_eta CASCADE', [], QueryContext.Schema);
  });

  const refusal = (tenant: string): Promise<unknown> =>
    runInTenant(tenant, async () => await LcpDocument.all()).then(
      () => undefined,
      (err: unknown) => err,
    );
  // the next statement opens the connection again, and the check runs again
  const reopen = (tenant: string): Promise<void> => placed.orm.removeConnection(`lcp@${tenant}`);

  it("refuses a row that names another tenant's schema, and serves that tenant", async () => {
    await lifecycle.provision({ id: 'acme', slug: 'acme', name: 'Acme' });
    await runInTenant('acme', () => LcpDocument.insert({ Id: 1, title: 'acme contract' }));
    await seedTenant({ id: 'globex', placement: { kind: 'schema', schema: 't_acme' } });

    const refused = await refusal('globex');
    expect(refused).to.be.instanceOf(TenantUnavailable);
    expect(refused instanceof Error ? refused.message : '').to.include('the schema "t_acme" is not marked for this row of tenant "globex"');
    expect(await runInTenant('acme', async () => (await LcpDocument.all()).map((d) => d.title))).to.deep.eq(['acme contract']);
  });

  it("refuses the schema of the same id made by another installation (another row's token)", async () => {
    await lifecycle.provision({ id: 'delta', slug: 'delta', name: 'Delta' });
    const own = (await requireRow('delta')).lifecycleRecord();
    await seedLifecycle('delta', { ...own, schemaToken: 'fedcba9876543210fedcba9876543210' });
    await reopen('delta');
    expect(await refusal('delta')).to.be.instanceOf(TenantUnavailable);

    await seedLifecycle('delta', own);
    await reopen('delta');
    expect(await runInTenant('delta', async () => (await LcpDocument.all()).length)).to.eq(0);
  });

  it('refuses a row without a schema token, though the schema carries a mark of that id', async () => {
    await lifecycle.provision({ id: 'eta', slug: 'eta', name: 'Eta' });
    const own = (await requireRow('eta')).lifecycleRecord();
    await seedLifecycle('eta', { migrated: own.migrated });
    await reopen('eta');
    const refused = await refusal('eta');
    expect(refused).to.be.instanceOf(TenantUnavailable);
    expect(refused instanceof Error ? refused.message : '').to.include('is not marked for this row of tenant "eta"');
  });

  it('opens no connection of a deleting tenant', async () => {
    await lifecycle.provision({ id: 'eps', slug: 'eps', name: 'Eps' });
    await TenantModel.update({ state: 'deleting' }).where('id', 'eps');
    await reopen('eps');
    const refused = await refusal('eps');
    expect(refused instanceof Error ? refused.message : '').to.include('tenant "eps" is deleting');
  });

  it('refuses a schema that holds a copy of a shared table', async () => {
    await lifecycle.provision({ id: 'zeta', slug: 'zeta', name: 'Zeta' });
    await placed.base.executeOnDb('CREATE TABLE t_zeta.lcp_member (id int)', [], QueryContext.Schema);
    await reopen('zeta');
    const refused = await refusal('zeta');
    expect(refused instanceof Error ? refused.message : '').to.include('holds lcp_member');
  });

  it('reads the tenant row once and the tables of its schema once at every open, never from an earlier open', async () => {
    await lifecycle.provision({ id: 'acme', slug: 'acme', name: 'Acme' });
    const read = async (): Promise<number> => (await runInTenant('acme', async () => await LcpDocument.all())).length;
    await read();
    const statements = sinon.spy(placed.base, 'executeOnDb');
    const tables = sinon.spy(placed.base, 'tablesIn');
    const rowReads = (): number => statements.getCalls().filter((call) => /\bfrom\s+"?tenants"?/i.test(String(call.args[0]))).length;
    const schemaReads = (): number => tables.getCalls().filter((call) => call.args[0] === 't_acme').length;
    try {
      // admission reads the row too (registryCacheMs: 0): a run on an open connection gives that count
      await read();
      const admission = rowReads();
      for (let open = 1; open <= 2; open++) {
        statements.resetHistory();
        tables.resetHistory();
        await reopen('acme');
        await read();
        expect({ open, rows: rowReads() - admission, tables: schemaReads() }).to.deep.eq({ open, rows: 1, tables: 1 });
      }
    } finally {
      statements.restore();
      tables.restore();
    }
    await TenantModel.update({ state: 'deleting' }).where('id', 'acme');
    await reopen('acme');
    const refused = await refusal('acme');
    expect(refused instanceof Error ? refused.message : '').to.include('tenant "acme" is deleting');
  });
});
