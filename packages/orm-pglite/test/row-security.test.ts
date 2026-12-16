import 'mocha';
import { expect } from 'chai';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import type { Class } from '@spinajs/di';
import '@spinajs/log';
import { Orm, executeSql, sql } from '@spinajs/orm';
import { createTestApp, type TestApp } from '@spinajs/testing';

import { PgliteOrmDriver } from '../src/index.js';

const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };
const ODD = 'rs$$odd';

const configuration: Class<Configuration> = class RowSecurityConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.set('logger', SILENT);
    this.set('db', { StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-pglite', Name: 'rowsec' }] });
  }
};

type State = { rls: boolean; forced: boolean };

describe('PGlite row level security, inherited from the postgres driver', function () {
  let app: TestApp;
  let driver: PgliteOrmDriver;

  const state = async (table: string): Promise<State> =>
    (await executeSql(sql<State>`SELECT relrowsecurity AS rls, relforcerowsecurity AS forced FROM pg_catalog.pg_class WHERE relname = ${table}`, { connection: 'rowsec' }))[0];

  before(async () => {
    app = await createTestApp({ configuration, register: (c) => c.register(PgliteOrmDriver).as('orm-driver-pglite') });
    driver = (await app.resolve(Orm)).Connections.get('rowsec') as PgliteOrmDriver;
    await driver.schema().raw('CREATE TABLE rs_plain (id int, tenant_id text)');
    await driver.schema().raw(`CREATE TABLE "${ODD}" (id int)`);
  });

  after(async () => {
    await app?.dispose();
  });

  it('enables and forces, and switches off only once the last policy is gone', async () => {
    await driver.schema().rowSecurity('rs_plain').enable().force();
    expect(await state('rs_plain')).to.deep.eq({ rls: true, forced: true });

    await driver.schema().raw('CREATE POLICY other ON rs_plain USING (true)');
    await driver.schema().rowSecurity('rs_plain').noForce().disable().whenNoPolicyLeft();
    expect(await state('rs_plain')).to.deep.eq({ rls: true, forced: true });

    await driver.schema().raw('DROP POLICY other ON rs_plain');
    await driver.schema().rowSecurity('rs_plain').noForce().disable().whenNoPolicyLeft();
    expect(await state('rs_plain')).to.deep.eq({ rls: false, forced: false });
  });

  it('runs the conditional statement on a table whose name holds dollar signs', async () => {
    await driver.schema().rowSecurity(ODD).enable().force();
    await driver.schema().rowSecurity(ODD).noForce().disable().whenNoPolicyLeft();
    expect(await state(ODD)).to.deep.eq({ rls: false, forced: false });
  });

  it('creates a restrictive policy with a WITH CHECK built from conditions', async () => {
    await driver.schema().createPolicy('rs_only_t1', 'rs_plain', (p) => {
      p.restrictive()
        .for('ALL')
        .where('tenant_id', 't1')
        .withCheck(function () {
          this.where('tenant_id', 't1');
        });
    });
    const rows = await executeSql(sql<{ permissive: boolean; check: string }>`SELECT polpermissive AS permissive, pg_get_expr(polwithcheck, polrelid) AS check FROM pg_catalog.pg_policy WHERE polname = 'rs_only_t1'`, { connection: 'rowsec' });
    expect(rows).to.have.length(1);
    expect(rows[0].permissive).to.eq(false);
    expect(rows[0].check).to.include("'t1'");
    await driver.schema().dropPolicy('rs_only_t1', 'rs_plain');
  });
});
