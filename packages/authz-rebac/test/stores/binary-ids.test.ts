import * as chai from 'chai';
import 'mocha';
import { DI } from '@spinajs/di';
import type { OrmDriver } from '@spinajs/orm';

import { AuthzRebacBinaryIds_2026_11_26_00_01_00, DbTupleStore } from '../../src/index.js';
import { bootDb, rawQuery, statementsDuring } from '../support/db.js';
import type { TestDb } from '../support/db.js';
import { ref, set, tuple, user } from '../support/world.js';

const expect = chai.expect;
const admin = user('admin');

describe('DbTupleStore on MySQL: ids are compared byte for byte', function () {
  this.timeout(120000);

  let db: TestDb;

  before(async function () {
    // Without a Mocha context the harness throws instead of skipping when the server does not answer.
    db = await bootDb('binary_ids', process.env.ORM_TEST_REQUIRE_MYSQL === '1' ? undefined : this, 'mysql');
  });

  after(async () => {
    await db?.dispose();
  });

  it('reads the tuples of the object it is asked for, not of its case or accent variants', async () => {
    const store = new DbTupleStore();
    await store.write([tuple(ref('doc', 'abc'), 'viewer', user('u1')), tuple(ref('doc', 'ABC'), 'viewer', user('u2')), tuple(ref('doc', 'ábc'), 'viewer', user('u3'))], [], admin);

    expect((await store.read(ref('doc', 'abc'), 'viewer')).map((t) => t.subject)).to.deep.equal([user('u1')]);
  });

  it('finds a subject set by its own id only', async () => {
    const store = new DbTupleStore();
    await store.write([tuple(ref('doc', 'd1'), 'viewer', set('group', 'eng', 'member')), tuple(ref('doc', 'd2'), 'viewer', set('group', 'ENG', 'member'))], [], admin);

    expect(await store.reverse(set('group', 'eng', 'member'), 'viewer', 'doc')).to.deep.equal([ref('doc', 'd1')]);
  });

  it('keeps the variant rows written before the migration and tells them apart after it', async () => {
    const migration = new AuthzRebacBinaryIds_2026_11_26_00_01_00();
    await migration.down(db.driver);
    const store = new DbTupleStore();
    await store.write([tuple(ref('doc', 'x'), 'viewer', user('u4')), tuple(ref('doc', 'X'), 'viewer', user('u5'))], [], admin);
    await migration.up(db.driver);

    expect((await store.read(ref('doc', 'x'), 'viewer')).map((t) => t.subject)).to.deep.equal([user('u4')]);
    expect((await store.read(ref('doc', 'X'), 'viewer')).map((t) => t.subject)).to.deep.equal([user('u5')]);
  });

  it('tells apart ids that differ only by trailing blanks, as the default collation of MySQL 8 does', async () => {
    const store = new DbTupleStore();
    await store.write([tuple(ref('doc', 'tb'), 'viewer', user('u6')), tuple(ref('doc', 'tb '), 'viewer', user('u7'))], [], admin);

    expect((await store.read(ref('doc', 'tb'), 'viewer')).map((t) => t.subject)).to.deep.equal([user('u6')]);
  });
});

describe('AuthzRebacBinaryIds migration without a MySQL server', function () {
  this.timeout(120000);

  /** A MySQL driver that never connects: it answers the collation read with `collations` and records every statement. */
  async function fakeMySql(collations: string[]): Promise<{ driver: OrmDriver; statements: string[] }> {
    const { MySqlOrmDriver } = await import('@spinajs/orm-mysql');
    const driver = await DI.child().resolve<OrmDriver>(MySqlOrmDriver, [{ Name: 'rebac-binary-ids-fake', Driver: 'orm-driver-mysql', Host: '127.0.0.1', Port: 9, Database: 'rebac_fake' }]);
    const statements: string[] = [];
    const executor = driver as unknown as { executeOnDb(sql: string, bindings: unknown[]): Promise<unknown> };
    executor.executeOnDb = async (sql) => {
      statements.push(sql);
      return /COLLATIONS/.test(sql) ? collations.map((COLLATION_NAME) => ({ COLLATION_NAME })) : /TABLES/.test(sql) ? [{ TABLE_COLLATION: 'utf8mb4_0900_ai_ci' }] : [];
    };
    return { driver, statements };
  }

  const alters = (statements: string[]): string[] => statements.filter((s) => /^ALTER TABLE/i.test(s));

  it('gives every id column utf8mb4_0900_bin where the server has it', async () => {
    const { driver, statements } = await fakeMySql(['utf8mb4_0900_bin']);
    await new AuthzRebacBinaryIds_2026_11_26_00_01_00().up(driver);

    const ddl = alters(statements).join('\n');
    for (const [column, length] of [['object_id', 128], ['subject_id', 128], ['subject_key', 320]] as const) {
      expect(ddl).to.match(new RegExp(`MODIFY \`${column}\` VARCHAR\\(${length}\\) CHARACTER SET 'utf8mb4' COLLATE 'utf8mb4_0900_bin' NOT NULL`, 'i'));
    }
    expect(ddl).not.to.match(/namespace|relation|tuple_key/);
  });

  it('falls back to utf8mb4_bin on a server without utf8mb4_0900_bin', async () => {
    const { driver, statements } = await fakeMySql([]);
    await new AuthzRebacBinaryIds_2026_11_26_00_01_00().up(driver);

    expect(alters(statements).join('\n')).to.match(/COLLATE 'utf8mb4_bin'/).and.not.match(/0900/);
    // No unique key holds the ids, so the collision check runs no query here.
    expect(statements.filter((sql) => /EXISTS/i.test(sql))).to.deep.eq([]);
  });

  it('down gives the columns back without a collation, so they take the table default', async () => {
    const { driver, statements } = await fakeMySql(['utf8mb4_0900_bin']);
    await new AuthzRebacBinaryIds_2026_11_26_00_01_00().down(driver);

    const ddl = alters(statements).join('\n');
    for (const [column, length] of [['object_id', 128], ['subject_id', 128], ['subject_key', 320]] as const) {
      expect(ddl).to.match(new RegExp(`MODIFY \`${column}\` VARCHAR\\(${length}\\) NOT NULL`, 'i'));
    }
    expect(ddl).not.to.match(/COLLATE|CHARACTER SET/);
  });
});

describe('AuthzRebacBinaryIds migration on SQLite', function () {
  this.timeout(120000);

  let db: TestDb;

  before(async () => {
    db = await bootDb('binary_ids_sqlite');
  });

  after(async () => {
    await db?.dispose();
  });

  it('changes nothing: SQLite compares the ids byte for byte already', async () => {
    const store = new DbTupleStore();
    await store.write([tuple(ref('doc', 'abc'), 'viewer', user('u1')), tuple(ref('doc', 'ABC'), 'viewer', user('u2'))], [], admin);
    const migration = new AuthzRebacBinaryIds_2026_11_26_00_01_00();

    const ddl = await statementsDuring(db.driver, async () => {
      await migration.down(db.driver);
      await migration.up(db.driver);
    }, /./);

    expect(ddl).to.deep.equal([]);
    expect((await store.read(ref('doc', 'abc'), 'viewer')).map((t) => t.subject)).to.deep.equal([user('u1')]);
    expect(Number(((await rawQuery(db.driver, 'SELECT COUNT(*) AS n FROM authz_rebac_tuple')) as { n: number }[])[0].n)).to.equal(2);
  });
});
