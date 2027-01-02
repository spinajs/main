import * as chai from 'chai';
import 'mocha';
import { randomBytes } from 'node:crypto';
import { DI } from '@spinajs/di';
import { OrmException, QueryContext } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { MySqlOrmDriver } from '@spinajs/orm-mysql';

import { AuthzAbacBinaryIds_2026_11_26_00_00_00, AuthzAbac_2026_10_01_00_00_00 } from '../../src/index.js';
import { bootDb, rawQuery } from '../support/db.js';
import type { TestDb } from '../support/db.js';

const expect = chai.expect;
const SERVER = { Host: '127.0.0.1', Port: Number(process.env.ORM_TEST_MYSQL_PORT ?? 13306), User: 'root', Password: 'root' };

const refusalOf = (work: Promise<void>): Promise<unknown> =>
  work.then(
    () => undefined,
    (err: unknown) => err,
  );

describe('authz_policy on MySQL: ids are compared byte for byte', function () {
  this.timeout(120000);

  const database = `v4_sx_27_${randomBytes(4).toString('hex')}`;
  let admin: OrmDriver | undefined;
  let driver: OrmDriver | undefined;
  let created = false;

  before(async function () {
    const candidate = await DI.child().resolve<OrmDriver>(MySqlOrmDriver, [{ Name: 'abac-ids-admin', Driver: 'orm-driver-mysql', ...SERVER, Pool: { Max: 1 } }]);
    try {
      await candidate.connect();
    } catch (err) {
      if (process.env.ORM_TEST_REQUIRE_MYSQL === '1') throw err;
      console.warn(`      MySQL at ${SERVER.Host}:${SERVER.Port} is unreachable, suite skipped (set ORM_TEST_REQUIRE_MYSQL=1 to fail instead)`);
      this.skip();
    }
    admin = candidate;
    await rawQuery(admin, `CREATE DATABASE ${database}`, [], QueryContext.Schema);
    created = true;
    driver = await DI.child().resolve<OrmDriver>(MySqlOrmDriver, [{ Name: 'abac-ids', Driver: 'orm-driver-mysql', ...SERVER, Database: database, Pool: { Max: 1 } }]);
    await driver.connect();
    await new AuthzAbac_2026_10_01_00_00_00().up(driver);
    await new AuthzAbacBinaryIds_2026_11_26_00_00_00().up(driver);
  });

  after(async () => {
    await driver?.disconnect();
    if (admin) {
      if (created) await rawQuery(admin, `DROP DATABASE IF EXISTS ${database}`, [], QueryContext.Schema);
      await admin.disconnect();
    }
  });

  it('finds a policy by its own id, not by an id of another case or with a trailing blank', async () => {
    await rawQuery(driver!, "INSERT INTO authz_policy (id, effect, permissions, created_at) VALUES ('p1', 'permit', '[]', '2026-09-30 08:15:30')", [], QueryContext.Insert);

    expect(await rawQuery(driver!, 'SELECT id FROM authz_policy WHERE id = ?', ['P1'])).to.deep.equal([]);
    expect(await rawQuery(driver!, 'SELECT id FROM authz_policy WHERE id = ?', ['p1 '])).to.deep.equal([]);
    expect(await rawQuery(driver!, 'SELECT id FROM authz_policy WHERE id = ?', ['p1'])).to.deep.equal([{ id: 'p1' }]);
  });

  it('refuses down, naming both ids and changing nothing, while two ids differ only by case', async () => {
    await rawQuery(driver!, "INSERT INTO authz_policy (id, effect, permissions, created_at) VALUES ('q1', 'permit', '[]', '2026-09-30 08:15:30'), ('Q1', 'permit', '[]', '2026-09-30 08:15:30')", [], QueryContext.Insert);

    const refused = await refusalOf(new AuthzAbacBinaryIds_2026_11_26_00_00_00().down(driver!));

    expect(refused).to.be.instanceOf(OrmException);
    expect((refused as Error).message).to.match(/authz_policy: down would make rows one .*"Q1".*nothing was changed/);
    expect(await rawQuery(driver!, 'SELECT id FROM authz_policy WHERE id = ?', ['Q1'])).to.deep.equal([{ id: 'Q1' }]);
  });

  it('migrates down and up again once no two ids differ only by case', async () => {
    await rawQuery(driver!, "DELETE FROM authz_policy WHERE id = 'Q1'", [], QueryContext.Delete);
    const migration = new AuthzAbacBinaryIds_2026_11_26_00_00_00();
    await migration.down(driver!);
    await migration.up(driver!);

    expect(await rawQuery(driver!, 'SELECT id FROM authz_policy WHERE id = ?', ['P1'])).to.deep.equal([]);
    expect(await rawQuery(driver!, 'SELECT id FROM authz_policy WHERE id = ?', ['q1'])).to.deep.equal([{ id: 'q1' }]);
  });
});

describe('AuthzAbacBinaryIds migration without a MySQL server', function () {
  this.timeout(120000);

  /** A MySQL driver that never connects: it answers the information_schema reads and the collision check, and records every statement. */
  async function fakeMySql(collations: string[], collisions: Record<string, string>[] = [], tableCollation = 'utf8mb4_0900_ai_ci'): Promise<{ driver: OrmDriver; statements: string[] }> {
    const driver = await DI.child().resolve<OrmDriver>(MySqlOrmDriver, [{ Name: 'abac-binary-ids-fake', Driver: 'orm-driver-mysql', Host: '127.0.0.1', Port: 9, Database: 'abac_fake' }]);
    const statements: string[] = [];
    const executor = driver as unknown as { executeOnDb(sql: string, bindings: unknown[]): Promise<unknown> };
    executor.executeOnDb = async (sql) => {
      statements.push(sql);
      if (sql.includes('`COLLATIONS`')) return collations.map((COLLATION_NAME) => ({ COLLATION_NAME }));
      if (sql.includes('`TABLES`')) return [{ TABLE_COLLATION: tableCollation }];
      if (/EXISTS/i.test(sql)) return collisions;
      return [];
    };
    return { driver, statements };
  }

  const alters = (statements: string[]): string[] => statements.filter((s) => /^ALTER TABLE/i.test(s));
  const modify = (collate: string): string[] => [`ALTER TABLE \`authz_policy\` MODIFY \`id\` VARCHAR(64)${collate} NOT NULL`, `ALTER TABLE \`authz_policy\` MODIFY \`scope_id\` VARCHAR(64)${collate} NOT NULL DEFAULT ''`];

  it('gives id and scope_id utf8mb4_0900_bin where the server has it, keeping NOT NULL and the default, without a collision check', async () => {
    const { driver, statements } = await fakeMySql(['utf8mb4_0900_bin']);
    await new AuthzAbacBinaryIds_2026_11_26_00_00_00().up(driver);

    expect(alters(statements)).to.deep.equal(modify(" CHARACTER SET 'utf8mb4' COLLATE 'utf8mb4_0900_bin'"));
    expect(statements.filter((s) => /EXISTS/i.test(s))).to.deep.equal([]);
  });

  it('falls back to utf8mb4_bin, checking the primary key first', async () => {
    const { driver, statements } = await fakeMySql([]);
    await new AuthzAbacBinaryIds_2026_11_26_00_00_00().up(driver);

    const checks = statements.filter((s) => /EXISTS/i.test(s));
    expect(checks).to.have.length(1);
    expect(checks[0]).to.include('CONVERT(a.id USING utf8mb4) COLLATE utf8mb4_bin = CONVERT(b.id USING utf8mb4) COLLATE utf8mb4_bin AND NOT (a.id = b.id)');
    expect(statements.indexOf(checks[0])).to.be.below(statements.indexOf(alters(statements)[0]));
    expect(alters(statements)).to.deep.equal(modify(" CHARACTER SET 'utf8mb4' COLLATE 'utf8mb4_bin'"));
  });

  it('refuses down before the first ALTER when two policy ids would become one, naming them', async () => {
    const { driver, statements } = await fakeMySql(['utf8mb4_0900_bin'], [{ id: 'Q1' }, { id: 'q1' }]);

    const refused = await refusalOf(new AuthzAbacBinaryIds_2026_11_26_00_00_00().down(driver));

    expect(refused).to.be.instanceOf(OrmException);
    expect((refused as Error).message).to.match(/authz_policy: down would make rows one .*"Q1".*nothing was changed/);
    expect(statements.find((s) => /EXISTS/i.test(s))).to.include('CONVERT(a.id USING utf8mb4) COLLATE utf8mb4_0900_ai_ci = CONVERT(b.id USING utf8mb4) COLLATE utf8mb4_0900_ai_ci AND NOT (a.id = b.id)');
    expect(alters(statements)).to.deep.equal([]);
  });

  it('checks a latin1 table under its own charset on down, so COLLATE never meets another charset', async () => {
    const { driver, statements } = await fakeMySql(['utf8mb4_0900_bin'], [], 'latin1_swedish_ci');
    await new AuthzAbacBinaryIds_2026_11_26_00_00_00().down(driver);

    expect(statements.find((s) => /EXISTS/i.test(s))).to.include('CONVERT(a.id USING latin1) COLLATE latin1_swedish_ci = CONVERT(b.id USING latin1) COLLATE latin1_swedish_ci');
  });

  it('down gives both columns back without a collation, keeping NOT NULL and the default', async () => {
    const { driver, statements } = await fakeMySql(['utf8mb4_0900_bin']);
    await new AuthzAbacBinaryIds_2026_11_26_00_00_00().down(driver);

    expect(alters(statements)).to.deep.equal(modify(''));
  });
});

describe('AuthzAbacBinaryIds migration on SQLite', function () {
  this.timeout(120000);
  let db: TestDb | undefined;

  before(async function () {
    db = await bootDb(this, 'sqlite', 'sx27_binary_ids');
  });

  after(async () => {
    await db?.dispose();
  });

  it('changes nothing: SQLite compares the ids byte for byte already', async () => {
    const driver = db!.driver;
    await rawQuery(driver, "INSERT INTO authz_policy (id, effect, permissions, created_at) VALUES ('s1', 'permit', '[]', '2026-09-30 08:15:30'), ('S1', 'permit', '[]', '2026-09-30 08:15:30')", [], QueryContext.Insert);
    const executor = driver as unknown as { executeOnDb(sql: string, bindings: unknown[], context: QueryContext): Promise<unknown> };
    const original = executor.executeOnDb.bind(executor);
    const seen: string[] = [];
    executor.executeOnDb = (sql, bindings, context) => {
      seen.push(sql);
      return original(sql, bindings, context);
    };
    try {
      const migration = new AuthzAbacBinaryIds_2026_11_26_00_00_00();
      await migration.down(driver);
      await migration.up(driver);
    } finally {
      executor.executeOnDb = original;
    }

    expect(seen).to.deep.equal([]);
    expect(await rawQuery(driver, 'SELECT id FROM authz_policy WHERE id = ?', ['s1'])).to.deep.equal([{ id: 's1' }]);
  });
});
