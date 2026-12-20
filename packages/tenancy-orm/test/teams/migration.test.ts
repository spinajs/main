import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';

import { DI } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import { OrmException, QueryContext } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { MySqlOrmDriver } from '@spinajs/orm-mysql';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { randomUUID } from 'node:crypto';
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
      const column = (await driver.schema().tableInfo(table))?.find((c) => c.Name === 'tenant_id');
      expect(column?.Nullable, table).to.eq(true);
    }
    for (const table of ['groups', 'team_invitations', 'team_invitation_uses']) {
      expect((await driver.schema().tableIndexes(table))?.find((i) => i.name === `${table}_tenant`), table).to.have.deep.property('columns', ['tenant_id']);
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
  const opened: SqliteOrmDriver[] = [];

  const run = (fk: SqliteOrmDriver, sql: string) => fk.executeOnDb(sql, [], QueryContext.Schema);
  const read = (fk: SqliteOrmDriver, sql: string) => fk.executeOnDb(sql, [], QueryContext.Select);

  /** A database of its own with the teams tables, a parent team with every column set, its child, and a group of the child. */
  async function seeded(): Promise<SqliteOrmDriver> {
    const fk = await DI.RootContainer.resolve(SqliteOrmDriver, [{ Name: `teams-fk-${opened.length}`, Driver: 'orm-driver-sqlite', Filename: ':memory:', ForeignKeys: true }]);
    opened.push(fk);
    await fk.connect();
    await new Teams_2026_10_14_00_00_00().up(fk);
    await new TeamsInvitations_2026_10_14_00_01_00().up(fk);
    await run(fk, `INSERT INTO teams (id, parent_id, slug, name, description, archived_at, deleted_at, created_by, created_at, updated_at)
      VALUES ('t-1', NULL, 'parent', 'Parent', 'the parent', '2026-01-02 03:04:05', '2026-02-03 04:05:06', 'user:ann', '2026-01-01 00:00:00', '2026-01-05 00:00:00')`);
    await run(fk, `INSERT INTO teams (id, parent_id, slug, name, created_at, updated_at) VALUES ('t-2', 't-1', 'child', 'Child', '2026-01-03 00:00:00', '2026-01-04 00:00:00')`);
    await run(fk, `INSERT INTO groups (id, team_id, slug, name, created_at, updated_at) VALUES ('g-1', 't-2', 'crew', 'Crew', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`);
    return fk;
  }

  const teams = async (fk: SqliteOrmDriver) => (await read(fk, 'SELECT * FROM teams ORDER BY id')) as Record<string, unknown>[];

  after(async () => {
    for (const fk of opened) await fk.disconnect();
  });

  it('runs outside the migration transaction', () => {
    expect(new TeamsTenancy_2026_12_01_00_00_00().transaction).to.eq(false);
  });

  it('rebuilds teams under a group that names a team, keeping every row, index and foreign key', async () => {
    const fk = await seeded();
    const before = await teams(fk);

    await new TeamsTenancy_2026_12_01_00_00_00().up(fk);

    const after = await teams(fk);
    expect(after.map((row) => row.tenant_id)).to.deep.eq([null, null]);
    expect(after.map(({ tenant_id: _tenant, ...row }) => row)).to.deep.eq(before);
    const indexes = await fk.schema().tableIndexes('teams');
    expect(indexes.find((i) => i.name === 'teams_parent')).to.include({ unique: false }).and.to.have.deep.property('columns', ['parent_id']);
    expect(indexes.find((i) => i.name === 'teams_tenant_slug')).to.include({ unique: true }).and.to.have.deep.property('columns', ['tenant_id', 'slug']);
    expect(indexes.filter((i) => i.unique && !i.primary).map((i) => i.columns)).to.deep.eq([['tenant_id', 'slug']]);
    expect((await fk.schema().tableForeignKeys('teams')).map(({ column, table, references }) => ({ column, table, references }))).to.deep.eq([{ column: 'parent_id', table: 'teams', references: 'id' }]);
    expect(await read(fk, 'PRAGMA foreign_key_check')).to.deep.eq([]);
    expect(await read(fk, 'SELECT g.id FROM groups g JOIN teams t ON t.id = g.team_id')).to.deep.eq([{ id: 'g-1' }]);
    expect(await read(fk, 'PRAGMA foreign_keys')).to.deep.eq([{ foreign_keys: 1 }]);
  });

  it('keeps a column, an index and a trigger the app added to teams', async () => {
    const fk = await seeded();
    await run(fk, 'ALTER TABLE teams ADD COLUMN cost_center TEXT');
    await run(fk, "UPDATE teams SET cost_center = 'cc-1' WHERE id = 't-1'");
    await run(fk, 'CREATE INDEX teams_by_name ON teams (name)');
    await run(fk, 'CREATE TRIGGER teams_touch AFTER UPDATE ON teams BEGIN SELECT 1; END');
    const before = await teams(fk);

    await new TeamsTenancy_2026_12_01_00_00_00().up(fk);

    expect((await teams(fk)).map(({ tenant_id: _tenant, ...row }) => row)).to.deep.eq(before);
    expect((await fk.schema().tableIndexes('teams')).map((i) => i.name)).to.include('teams_by_name');
    expect(await read(fk, `SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'teams_touch'`)).to.deep.eq([{ name: 'teams_touch' }]);
    expect(await read(fk, 'PRAGMA foreign_keys')).to.deep.eq([{ foreign_keys: 1 }]);
  });

  it('refuses a view that names teams, and leaves teams as it was', async () => {
    const fk = await seeded();
    await run(fk, 'CREATE VIEW team_names AS SELECT id, name FROM teams');
    const before = await teams(fk);

    await expect(new TeamsTenancy_2026_12_01_00_00_00().up(fk)).to.be.rejectedWith(
      NotSupported,
      'sqlite rebuilds teams by renaming a new table, which fails on view team_names that name it: drop them first and create them again after',
    );

    expect(await teams(fk)).to.deep.eq(before);
    expect(await read(fk, 'PRAGMA foreign_keys')).to.deep.eq([{ foreign_keys: 1 }]);
  });

  it('refuses a trigger of another table that names teams, and leaves teams as it was', async () => {
    const fk = await seeded();
    await run(fk, 'CREATE TRIGGER groups_touch AFTER UPDATE ON groups BEGIN UPDATE teams SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.team_id; END');
    const before = await teams(fk);

    await expect(new TeamsTenancy_2026_12_01_00_00_00().up(fk)).to.be.rejectedWith(NotSupported, 'fails on trigger groups_touch that name it');

    expect(await teams(fk)).to.deep.eq(before);
    expect(await read(fk, 'PRAGMA foreign_keys')).to.deep.eq([{ foreign_keys: 1 }]);
  });

  it('leaves teams untouched and the keys enforced when a later statement fails', async () => {
    const fk = await seeded();
    // The migration creates this index after it rebuilt teams.
    await run(fk, 'CREATE INDEX team_invitations_tenant ON team_invitations (id)');
    const before = await teams(fk);

    await expect(new TeamsTenancy_2026_12_01_00_00_00().up(fk)).to.be.rejected;

    expect(await teams(fk)).to.deep.eq(before);
    expect(await read(fk, `SELECT name FROM sqlite_master WHERE name IN ('teams__tenancy', 'teams__rebuild')`)).to.deep.eq([]);
    expect(((await read(fk, 'PRAGMA index_list(teams)')) as { origin: string }[]).filter((i) => i.origin === 'u')).to.have.length(1);
    expect((await fk.schema().tableInfo('teams')).map((c) => c.Name)).to.not.include('tenant_id');
    await expect(run(fk, `INSERT INTO teams (id, slug, name, created_at, updated_at) VALUES ('t-3', 'parent', 'Again', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`)).to.be.rejected;
    expect(await read(fk, 'PRAGMA foreign_keys')).to.deep.eq([{ foreign_keys: 1 }]);
  });
});

// The docker fixture of orm-mysql's own tests, in a database of its own; never started or stopped here.
describe('the teams tenancy migration (mysql)', function () {
  this.timeout(120_000);
  const SERVER = { Driver: 'orm-driver-mysql', Host: '127.0.0.1', Port: 13306, User: 'root', Password: 'root' };
  const DATABASE = `tl02b8_${randomUUID().slice(0, 8)}`;
  let admin: MySqlOrmDriver | undefined;
  let driver: MySqlOrmDriver;

  before(async function () {
    try {
      admin = await DI.RootContainer.resolve(MySqlOrmDriver, [{ Name: 'teams-mysql-admin', ...SERVER }]);
      await admin.connect();
    } catch (err) {
      if (process.env.TENANCY_ORM_REQUIRE_SERVERS === '1') throw err;
      console.warn(`      mysql is unreachable (${err instanceof Error ? err.message : String(err)}), skipped`);
      admin = undefined;
      this.skip();
    }
    await admin.schema().raw(`CREATE DATABASE ${DATABASE}`);
    driver = await DI.RootContainer.resolve(MySqlOrmDriver, [{ Name: 'teams-mysql', ...SERVER, Database: DATABASE }]);
    await driver.connect();
    await new Teams_2026_10_14_00_00_00().up(driver);
    await new TeamsInvitations_2026_10_14_00_01_00().up(driver);
  });

  after(async () => {
    if (!admin) return;
    await driver?.disconnect();
    await admin.schema().raw(`DROP DATABASE IF EXISTS ${DATABASE}`);
    await admin.disconnect();
  });

  it('changes nothing when teams has no unique key over slug, so a second run fails the same way', async () => {
    const slugKey = (await driver.schema().tableIndexes('teams')).find((i) => i.unique && !i.primary && i.columns.join() === 'slug');
    if (!slugKey) throw new Error('the teams migration made no unique key over slug');
    await driver.index().table('teams').name(slugKey.name).drop();

    for (const attempt of [1, 2]) {
      await expect(new TeamsTenancy_2026_12_01_00_00_00().up(driver), `run ${attempt}`).to.be.rejectedWith(OrmException, 'table teams has no unique key over (slug)');
      expect((await driver.schema().tableInfo('teams')).map((c) => c.Name), `run ${attempt}`).to.not.include('tenant_id');
    }
  });
});
