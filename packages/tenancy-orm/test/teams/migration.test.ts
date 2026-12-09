import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';

import { DI } from '@spinajs/di';
import { QueryContext } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { Teams_2026_10_14_00_00_00, TeamsInvitations_2026_10_14_00_01_00 } from '@spinajs/teams';

import { TeamsTenancy_2026_12_01_00_00_00 } from '../../src/teams/index.js';
import { teamsStack } from './support/stack.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const TABLES = ['teams', 'groups', 'team_invitations', 'team_invitation_uses'];

describe('the teams tenancy migration (sqlite)', function () {
  this.timeout(60000);
  let driver: OrmDriver;

  before(async () => {
    const connection = (await teamsStack()).orm.Connections.get('default');
    if (!connection) throw new Error('no connection default');
    driver = connection;
  });

  it('gives the four team tables a nullable tenant column', async () => {
    for (const table of TABLES) {
      const column = (await driver.tableInfo(table))?.find((c) => c.Name === 'tenant_id');
      expect(column?.Nullable, table).to.eq(true);
    }
  });

  it('lets two tenants hold the same slug, and one tenant only once', async () => {
    const insert = (id: string, tenant: string) => driver.schema().raw(`INSERT INTO teams (id, tenant_id, slug, name, created_at, updated_at) VALUES ('${id}', '${tenant}', 'migrated', 'Migrated', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`);
    await insert('m-1', 'acme');
    await insert('m-2', 'globex');
    await expect(insert('m-3', 'acme')).to.be.rejected;
  });
});

describe('the teams tenancy migration (sqlite, foreign keys enforced)', function () {
  this.timeout(60000);
  let fk: SqliteOrmDriver;

  const run = (sql: string) => fk.executeOnDb(sql, [], QueryContext.Schema);
  const read = (sql: string) => fk.executeOnDb(sql, [], QueryContext.Select);

  before(async () => {
    await teamsStack();
    fk = await DI.RootContainer.resolve(SqliteOrmDriver, [{ Name: 'teams-fk', Driver: 'orm-driver-sqlite', Filename: ':memory:', ForeignKeys: true }]);
    await fk.connect();
    await new Teams_2026_10_14_00_00_00().up(fk);
    await new TeamsInvitations_2026_10_14_00_01_00().up(fk);
    await run(`INSERT INTO teams (id, slug, name, created_at, updated_at) VALUES ('t-1', 'kept', 'Kept', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`);
    await run(`INSERT INTO groups (id, team_id, slug, name, created_at, updated_at) VALUES ('g-1', 't-1', 'crew', 'Crew', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`);
  });

  after(async () => {
    await fk?.disconnect();
  });

  it('runs outside the migration transaction, where SQLite honours PRAGMA foreign_keys', () => {
    expect(new TeamsTenancy_2026_12_01_00_00_00().transaction).to.eq(false);
  });

  it('rebuilds teams under a group that names a team, and keeps the key enforced', async () => {
    await new TeamsTenancy_2026_12_01_00_00_00().up(fk);

    expect(await read('PRAGMA foreign_key_check')).to.deep.eq([]);
    expect(await read('SELECT g.id FROM groups g JOIN teams t ON t.id = g.team_id')).to.deep.eq([{ id: 'g-1' }]);
    expect(await read('PRAGMA foreign_keys')).to.deep.eq([{ foreign_keys: 1 }]);
  });
});
