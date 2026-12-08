import * as chai from 'chai';
import 'mocha';
import { DI } from '@spinajs/di';
import { OrmException } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

import { AUTHZ_RESOURCE_ANCESTOR_TABLE, AuthzResourceAncestorBinaryIds_2026_11_27_00_00_00 } from '../../src/ancestors/index.js';
import { TestDb } from '../support/db.js';
import { ancestorLinks, createAncestorTable, dropAncestorTable, insertLinks } from '../support/ancestors.js';

const expect = chai.expect;

describe('authz_resource_ancestor on MySQL: ids are compared byte for byte', function () {
  this.timeout(120000);
  let db: TestDb | undefined;

  before(async function () {
    if (!(await TestDb.mysqlReachable())) {
      if (process.env.ORM_TEST_REQUIRE_MYSQL === '1') throw new Error('ORM_TEST_REQUIRE_MYSQL=1 but MySQL at 127.0.0.1:13306 is unreachable');
      console.warn('      MySQL at 127.0.0.1:13306 is unreachable, suite skipped (set ORM_TEST_REQUIRE_MYSQL=1 to fail instead)');
      this.skip();
    }
    db = await TestDb.open({ mysql: true });
    await dropAncestorTable(db, 'mysql');
    await createAncestorTable(db, 'mysql');
    await new AuthzResourceAncestorBinaryIds_2026_11_27_00_00_00().up(db.driver('mysql'));
  });

  after(async () => {
    await db?.close();
  });

  const parentsOf = async (id: string): Promise<string[]> =>
    (await db!.driver('mysql').select<{ ancestor_id: string }[]>().from(AUTHZ_RESOURCE_ANCESTOR_TABLE).columns(['ancestor_id']).where('resource_type', 'doc').where('resource_id', id).orderBy('ancestor_id')).map((r) => r.ancestor_id);

  it('keeps the ancestors of ids that differ only by case, accents or trailing blanks apart', async () => {
    await db!.driver('mysql').insert().into(AUTHZ_RESOURCE_ANCESTOR_TABLE).values([
      { resource_type: 'doc', resource_id: 'abc', ancestor_type: 'folder', ancestor_id: 'f1', depth: 1 },
      { resource_type: 'doc', resource_id: 'ABC', ancestor_type: 'folder', ancestor_id: 'f1', depth: 1 },
      { resource_type: 'doc', resource_id: 'ábc', ancestor_type: 'folder', ancestor_id: 'f1', depth: 1 },
      { resource_type: 'doc', resource_id: 'abc ', ancestor_type: 'folder', ancestor_id: 'f1', depth: 1 },
      { resource_type: 'doc', resource_id: 'ABC', ancestor_type: 'folder', ancestor_id: 'f2', depth: 1 },
    ]);

    expect(await parentsOf('abc')).to.deep.equal(['f1']);
    expect(await parentsOf('ABC')).to.deep.equal(['f1', 'f2']);
  });

  it('refuses down, naming the rows and changing nothing, while two spellings of one id both exist', async () => {
    const refused = await new AuthzResourceAncestorBinaryIds_2026_11_27_00_00_00().down(db!.driver('mysql')).then(
      () => undefined,
      (err: unknown) => err,
    );

    expect(refused).to.be.instanceOf(OrmException);
    expect((refused as Error).message).to.match(/authz_resource_ancestor: down would make rows one .*"ABC".*nothing was changed/);
    expect(await parentsOf('abc')).to.deep.equal(['f1']);
  });

  it('migrates down and up again once no two ids differ only by case or accents', async () => {
    await db!.driver('mysql').del().from(AUTHZ_RESOURCE_ANCESTOR_TABLE).whereIn('resource_id', ['ABC', 'ábc']);
    const migration = new AuthzResourceAncestorBinaryIds_2026_11_27_00_00_00();
    await migration.down(db!.driver('mysql'));
    await migration.up(db!.driver('mysql'));
    await db!.driver('mysql').insert().into(AUTHZ_RESOURCE_ANCESTOR_TABLE).values({ resource_type: 'doc', resource_id: 'ABC', ancestor_type: 'folder', ancestor_id: 'f1', depth: 1 });

    expect(await parentsOf('abc')).to.deep.equal(['f1']);
    expect(await parentsOf('abc ')).to.deep.equal(['f1']);
    expect(await parentsOf('ABC')).to.deep.equal(['f1']);
  });
});

describe('AuthzResourceAncestorBinaryIds migration without a MySQL server', function () {
  this.timeout(120000);

  /** A MySQL driver that never connects: it answers the information_schema reads and the collision check, and records every statement. */
  async function fakeMySql(collations: string[], collisions: Record<string, string>[] = [], tableCollation = 'utf8mb4_0900_ai_ci'): Promise<{ driver: OrmDriver; statements: string[] }> {
    const { MySqlOrmDriver } = await import('@spinajs/orm-mysql');
    const driver = await DI.child().resolve<OrmDriver>(MySqlOrmDriver, [{ Name: 'authz-orm-binary-ids-fake', Driver: 'orm-driver-mysql', Host: '127.0.0.1', Port: 9, Database: 'authz_orm_fake' }]);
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
  const modify = (collate: string): string[] => ['resource_id', 'ancestor_id'].map((column) => `ALTER TABLE \`authz_resource_ancestor\` MODIFY \`${column}\` VARCHAR(64)${collate} NOT NULL`);

  it('gives both id columns utf8mb4_0900_bin where the server has it, keeping NOT NULL, without a collision check', async () => {
    const { driver, statements } = await fakeMySql(['utf8mb4_0900_bin']);
    await new AuthzResourceAncestorBinaryIds_2026_11_27_00_00_00().up(driver);

    expect(alters(statements)).to.deep.equal(modify(" CHARACTER SET 'utf8mb4' COLLATE 'utf8mb4_0900_bin'"));
    expect(statements.filter((s) => /EXISTS/i.test(s))).to.deep.equal([]);
  });

  it('falls back to utf8mb4_bin, checking the primary key first', async () => {
    const { driver, statements } = await fakeMySql([]);
    await new AuthzResourceAncestorBinaryIds_2026_11_27_00_00_00().up(driver);

    const checks = statements.filter((s) => /EXISTS/i.test(s));
    expect(checks).to.have.length(1);
    expect(checks[0]).to.include(
      'a.resource_type = b.resource_type AND CONVERT(a.resource_id USING utf8mb4) COLLATE utf8mb4_bin = CONVERT(b.resource_id USING utf8mb4) COLLATE utf8mb4_bin AND a.ancestor_type = b.ancestor_type AND CONVERT(a.ancestor_id USING utf8mb4) COLLATE utf8mb4_bin = CONVERT(b.ancestor_id USING utf8mb4) COLLATE utf8mb4_bin AND NOT (a.resource_type = b.resource_type AND a.resource_id = b.resource_id AND a.ancestor_type = b.ancestor_type AND a.ancestor_id = b.ancestor_id)',
    );
    expect(statements.indexOf(checks[0])).to.be.below(statements.indexOf(alters(statements)[0]));
    expect(alters(statements)).to.deep.equal(modify(" CHARACTER SET 'utf8mb4' COLLATE 'utf8mb4_bin'"));
  });

  it('refuses down before the first ALTER when two rows of the primary key would become one, naming them', async () => {
    const { driver, statements } = await fakeMySql(['utf8mb4_0900_bin'], [{ resource_type: 'doc', resource_id: 'ABC', ancestor_type: 'folder', ancestor_id: 'f1' }]);

    const refused = await new AuthzResourceAncestorBinaryIds_2026_11_27_00_00_00().down(driver).then(
      () => undefined,
      (err: unknown) => err,
    );

    expect(refused).to.be.instanceOf(OrmException);
    expect((refused as Error).message).to.match(/authz_resource_ancestor: down would make rows one .*"ABC".*nothing was changed/);
    expect(statements.find((s) => /EXISTS/i.test(s))).to.include(
      'a.resource_type = b.resource_type AND CONVERT(a.resource_id USING utf8mb4) COLLATE utf8mb4_0900_ai_ci = CONVERT(b.resource_id USING utf8mb4) COLLATE utf8mb4_0900_ai_ci AND a.ancestor_type = b.ancestor_type AND CONVERT(a.ancestor_id USING utf8mb4) COLLATE utf8mb4_0900_ai_ci = CONVERT(b.ancestor_id USING utf8mb4) COLLATE utf8mb4_0900_ai_ci AND NOT (a.resource_type = b.resource_type AND a.resource_id = b.resource_id AND a.ancestor_type = b.ancestor_type AND a.ancestor_id = b.ancestor_id)',
    );
    expect(alters(statements)).to.deep.equal([]);
  });

  it('checks a latin1 table under its own charset on down, so COLLATE never meets another charset', async () => {
    const { driver, statements } = await fakeMySql(['utf8mb4_0900_bin'], [], 'latin1_swedish_ci');
    await new AuthzResourceAncestorBinaryIds_2026_11_27_00_00_00().down(driver);

    expect(statements.find((s) => /EXISTS/i.test(s))).to.include(
      'CONVERT(a.resource_id USING latin1) COLLATE latin1_swedish_ci = CONVERT(b.resource_id USING latin1) COLLATE latin1_swedish_ci AND a.ancestor_type = b.ancestor_type AND CONVERT(a.ancestor_id USING latin1) COLLATE latin1_swedish_ci = CONVERT(b.ancestor_id USING latin1) COLLATE latin1_swedish_ci',
    );
  });

  it('down gives both columns back without a collation, keeping NOT NULL', async () => {
    const { driver, statements } = await fakeMySql(['utf8mb4_0900_bin']);
    await new AuthzResourceAncestorBinaryIds_2026_11_27_00_00_00().down(driver);

    expect(alters(statements)).to.deep.equal(modify(''));
  });
});

describe('AuthzResourceAncestorBinaryIds migration on SQLite', function () {
  this.timeout(120000);
  let db: TestDb | undefined;

  before(async () => {
    db = await TestDb.open();
    await createAncestorTable(db, 'sqlite');
  });

  after(async () => {
    if (db) await dropAncestorTable(db, 'sqlite');
    await db?.close();
  });

  it('changes nothing: SQLite compares the ids byte for byte already', async () => {
    const driver = db!.driver('sqlite');
    await insertLinks(driver, ['doc:abc>folder:f1@1', 'doc:ABC>folder:f2@1']);
    const executor = driver as unknown as { executeOnDb(sql: string, bindings: unknown[], context: unknown): Promise<unknown> };
    const original = executor.executeOnDb.bind(executor);
    const seen: string[] = [];
    executor.executeOnDb = (sql, bindings, context) => {
      seen.push(sql);
      return original(sql, bindings, context);
    };
    try {
      const migration = new AuthzResourceAncestorBinaryIds_2026_11_27_00_00_00();
      await migration.down(driver);
      await migration.up(driver);
    } finally {
      executor.executeOnDb = original;
    }

    expect(seen).to.deep.equal([]);
    expect(await ancestorLinks(driver)).to.deep.equal(['doc:ABC>folder:f2@1', 'doc:abc>folder:f1@1']);
  });
});
