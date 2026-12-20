import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';

import '@spinajs/log';
import { Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { PgliteOrmDriver } from '@spinajs/orm-pglite';
import { Teams_2026_10_14_00_00_00, TeamsInvitations_2026_10_14_00_01_00 } from '@spinajs/teams';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { createTestDatabase } from '@spinajs/testing-orm';
import type { TestDatabase } from '@spinajs/testing-orm';

import '../../src/index.js';
import { TeamsTenancy_2026_12_01_00_00_00 } from '../../src/teams/index.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '{message}' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };

describe('the teams tenancy migration (PGlite)', function () {
  this.timeout(120000);
  let db: TestDatabase;
  let app: TestApp;
  let driver: OrmDriver;

  before(async () => {
    db = await createTestDatabase({ migrate: false });
    app = await createTestApp({
      config: { logger: SILENT, db: { DefaultConnection: 'default', Connections: [db.config], Aliases: { authz: 'default', tenancy: 'default' }, StrictTableCheck: false } },
      register: (container) => container.register(PgliteOrmDriver).as('orm-driver-pglite'),
    });
    const connection = (await app.resolve(Orm)).Connections.get('default');
    if (!connection) throw new Error('no connection default');
    driver = connection;
    for (const migration of [new Teams_2026_10_14_00_00_00(), new TeamsInvitations_2026_10_14_00_01_00(), new TeamsTenancy_2026_12_01_00_00_00()]) await migration.up(driver);
  });

  after(async () => {
    await app?.dispose();
    await db?.dispose();
  });

  it('drops the global unique slug for one per tenant', async () => {
    const insert = (id: string, tenant: string) => driver.schema().raw(`INSERT INTO teams (id, tenant_id, slug, name, created_at, updated_at) VALUES ('${id}', '${tenant}', 'sales', 'Sales', NOW(), NOW())`);
    await insert('p-1', 'acme');
    await insert('p-2', 'globex');
    await expect(insert('p-3', 'acme')).to.be.rejected;
  });

  it('gives the other team tables a nullable tenant column', async () => {
    for (const table of ['groups', 'team_invitations', 'team_invitation_uses']) {
      const column = (await driver.schema().tableInfo(table))?.find((c) => c.Name === 'tenant_id');
      expect(column?.Nullable, table).to.eq(true);
    }
  });
});
