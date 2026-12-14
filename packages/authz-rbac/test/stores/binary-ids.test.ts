import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import type { PrincipalRef, ResourceRef } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import { OrmException } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

import { AuthzRbacBinaryIds_2026_11_26_00_00_00, DbAssignmentStore, subjectFromColumns, subjectKeyOf } from '../../src/index.js';
import { bootDb } from '../support/db.js';
import type { TestDb } from '../support/db.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const AT = new Date('2026-10-01T12:00:00.000Z');
const P1: ResourceRef = { type: 'project', id: 'p1' };
const row = (id: string, p: PrincipalRef, scope: ResourceRef = P1) => ({ id, subject_type: p.type, subject_id: p.id, subject_role: '', subject_key: subjectKeyOf(subjectFromColumns(p.type, p.id, '')), role: 'editor', scope_type: scope.type, scope_id: scope.id, tags: '', expires_at: null, granted_by: null, source: 'db', created_at: new Date('2026-09-30T08:15:30.000Z') });

describe('RBAC stores on MySQL: ids are compared byte for byte', function () {
  this.timeout(120000);

  let db: TestDb<'mysql'>;

  before(async function () {
    try {
      db = await bootDb(this, 'mysql', 'sx26_binary_ids');
    } catch (err) {
      if (process.env.ORM_TEST_REQUIRE_MYSQL === '1') throw new Error('ORM_TEST_REQUIRE_MYSQL=1 but MySQL at 127.0.0.1:13306 is unreachable', { cause: err });
      throw err;
    }
  });

  after(async () => {
    await db?.dispose();
  });

  it('gives a principal none of the grants of an id that differs from its own only by case or accents', async () => {
    await db.driver.insert().into('authz_assignment').values([row('a1', { type: 'user', id: 'Alice' }), row('a2', { type: 'user', id: 'Älice' })]);
    const store = db.container.resolve(DbAssignmentStore);

    expect(await store.forSubjects([{ type: 'user', id: 'alice' }], AT)).to.deep.equal([]);
  });

  it('holds both spellings of a subject at one role and scope, each with its own grant', async () => {
    await db.driver.insert().into('authz_assignment').values([row('a3', { type: 'user', id: 'bob' }), row('a4', { type: 'user', id: 'Bob' })]);
    const store = db.container.resolve(DbAssignmentStore);

    expect((await store.forSubjects([{ type: 'user', id: 'bob' }], AT)).map((a) => a.id)).to.deep.equal(['a3']);
  });

  it('keeps ids that differ only by trailing blanks apart, as the default collation of MySQL 8 does', async () => {
    await db.driver.insert().into('authz_assignment').values([row('a5', { type: 'user', id: 'carol' }), row('a6', { type: 'user', id: 'carol ' })]);
    const store = db.container.resolve(DbAssignmentStore);

    expect((await store.forSubjects([{ type: 'user', id: 'carol' }], AT)).map((a) => a.id)).to.deep.equal(['a5']);
  });

  it('refuses down, naming the rows and changing nothing, while two spellings of one id both exist', async () => {
    await expect(new AuthzRbacBinaryIds_2026_11_26_00_00_00().down(db.driver)).to.be.rejectedWith(OrmException, /authz_assignment: down would make rows one .*"bob".*nothing was changed/);
    const store = db.container.resolve(DbAssignmentStore);

    expect((await store.forSubjects([{ type: 'user', id: 'bob' }], AT)).map((a) => a.id)).to.deep.equal(['a3']);
  });

  it('migrates down and up again once no two ids differ only by case or accents', async () => {
    await db.driver.del().from('authz_assignment').whereIn('id', ['a2', 'a4']);
    const migration = new AuthzRbacBinaryIds_2026_11_26_00_00_00();
    await migration.down(db.driver);
    await migration.up(db.driver);

    expect((await db.container.resolve(DbAssignmentStore).forSubjects([{ type: 'user', id: 'bob' }], AT)).map((a) => a.id)).to.deep.equal(['a3']);
  });
});

describe('AuthzRbacBinaryIds migration without a MySQL server', function () {
  this.timeout(120000);

  /** A MySQL driver that never connects: it answers the information_schema reads and the collision check, and records every statement. */
  async function fakeMySql(collations: string[], collisions: Record<string, string>[] = [], tableCollation = 'utf8mb4_0900_ai_ci'): Promise<{ driver: OrmDriver; statements: string[] }> {
    const { MySqlOrmDriver } = await import('@spinajs/orm-mysql');
    const driver = await DI.child().resolve<OrmDriver>(MySqlOrmDriver, [{ Name: 'rbac-binary-ids-fake', Driver: 'orm-driver-mysql', Host: '127.0.0.1', Port: 9, Database: 'rbac_fake' }]);
    const statements: string[] = [];
    const executor = driver as unknown as { executeOnDb(sql: string, bindings: unknown[]): Promise<unknown> };
    executor.executeOnDb = async (sql) => {
      statements.push(sql);
      if (sql.includes('`COLLATIONS`')) return collations.map((COLLATION_NAME) => ({ COLLATION_NAME }));
      if (sql.includes('`TABLES`')) return [{ TABLE_COLLATION: tableCollation }];
      if (/EXISTS/i.test(sql) && sql.includes('`authz_assignment`')) return collisions;
      return [];
    };
    return { driver, statements };
  }

  const alters = (statements: string[]): string[] => statements.filter((s) => /^ALTER TABLE/i.test(s));

  /** The columns as the first migration created them: NOT NULL, and the defaults a MODIFY must restate. */
  const COLUMNS = [
    ['authz_assignment', 'subject_id', 64, ''],
    ['authz_assignment', 'subject_key', 200, ''],
    ['authz_assignment', 'scope_id', 64, " DEFAULT ''"],
    ['authz_subject_membership', 'member_key', 200, ''],
    ['authz_subject_membership', 'set_key', 200, ''],
    ['authz_rule', 'id', 160, ''],
    ['authz_rule', 'scope_id', 64, " DEFAULT ''"],
    ['authz_rule_subject', 'rule_id', 160, ''],
    ['authz_rule_subject', 'subject_id', 64, ''],
    ['authz_link', 'scope_id', 64, ''],
  ] as const;
  const modify = (collate: string): string[] => COLUMNS.map(([table, column, length, restated]) => `ALTER TABLE \`${table}\` MODIFY \`${column}\` VARCHAR(${length})${collate} NOT NULL${restated}`);

  it('gives every id column utf8mb4_0900_bin where the server has it, keeping NOT NULL and its default, without a collision check', async () => {
    const { driver, statements } = await fakeMySql(['utf8mb4_0900_bin']);
    await new AuthzRbacBinaryIds_2026_11_26_00_00_00().up(driver);

    expect(alters(statements)).to.deep.equal(modify(" CHARACTER SET 'utf8mb4' COLLATE 'utf8mb4_0900_bin'"));
    expect(statements.filter((s) => /EXISTS/i.test(s))).to.deep.equal([]);
  });

  it('falls back to utf8mb4_bin, checking every unique key first', async () => {
    const { driver, statements } = await fakeMySql([]);
    await new AuthzRbacBinaryIds_2026_11_26_00_00_00().up(driver);

    const checks = statements.filter((s) => /EXISTS/i.test(s));
    expect(checks).to.have.length(4);
    expect(checks[0])
      .to.include('a.subject_type = b.subject_type AND CONVERT(a.subject_id USING utf8mb4) COLLATE utf8mb4_bin = CONVERT(b.subject_id USING utf8mb4) COLLATE utf8mb4_bin')
      .and.include('CONVERT(a.scope_id USING utf8mb4) COLLATE utf8mb4_bin = CONVERT(b.scope_id USING utf8mb4) COLLATE utf8mb4_bin')
      .and.include('AND NOT (a.subject_type = b.subject_type AND a.subject_id = b.subject_id AND a.subject_role = b.subject_role AND a.role = b.role AND a.scope_type = b.scope_type AND a.scope_id = b.scope_id)');
    expect(checks.find((s) => s.includes('`authz_rule`'))).to.include('CONVERT(a.id USING utf8mb4) COLLATE utf8mb4_bin = CONVERT(b.id USING utf8mb4) COLLATE utf8mb4_bin AND NOT (a.id = b.id)');
    expect(statements.indexOf(checks[3])).to.be.below(statements.indexOf(alters(statements)[0]));
    expect(alters(statements)).to.deep.equal(modify(" CHARACTER SET 'utf8mb4' COLLATE 'utf8mb4_bin'"));
  });

  it('refuses down before the first ALTER when two rows of a unique key would become one, naming them', async () => {
    const { driver, statements } = await fakeMySql(['utf8mb4_0900_bin'], [{ subject_type: 'user', subject_id: 'bob', subject_role: '', role: 'editor', scope_type: 'project', scope_id: 'p1' }]);

    await expect(new AuthzRbacBinaryIds_2026_11_26_00_00_00().down(driver)).to.be.rejectedWith(OrmException, /authz_assignment: down would make rows one .*"bob".*nothing was changed/);
    expect(statements.find((s) => /EXISTS/i.test(s)))
      .to.include('a.subject_type = b.subject_type AND CONVERT(a.subject_id USING utf8mb4) COLLATE utf8mb4_0900_ai_ci = CONVERT(b.subject_id USING utf8mb4) COLLATE utf8mb4_0900_ai_ci')
      .and.include('CONVERT(a.scope_id USING utf8mb4) COLLATE utf8mb4_0900_ai_ci = CONVERT(b.scope_id USING utf8mb4) COLLATE utf8mb4_0900_ai_ci');
    expect(alters(statements)).to.deep.equal([]);
  });

  it('checks a latin1 table under its own charset on down, so COLLATE never meets another charset', async () => {
    const { driver, statements } = await fakeMySql(['utf8mb4_0900_bin'], [], 'latin1_swedish_ci');
    await new AuthzRbacBinaryIds_2026_11_26_00_00_00().down(driver);

    expect(statements.find((s) => /EXISTS/i.test(s) && s.includes('`authz_rule`'))).to.include('CONVERT(a.id USING latin1) COLLATE latin1_swedish_ci = CONVERT(b.id USING latin1) COLLATE latin1_swedish_ci AND NOT (a.id = b.id)');
  });

  it('down gives the columns back without a collation, keeping NOT NULL and the defaults', async () => {
    const { driver, statements } = await fakeMySql(['utf8mb4_0900_bin']);
    await new AuthzRbacBinaryIds_2026_11_26_00_00_00().down(driver);

    expect(alters(statements)).to.deep.equal(modify(''));
  });
});

describe('AuthzRbacBinaryIds migration on SQLite', function () {
  this.timeout(120000);

  let db: TestDb<'sqlite'>;

  before(async function () {
    db = await bootDb(this, 'sqlite', 'sx26_binary_ids_sqlite');
  });

  after(async () => {
    await db?.dispose();
  });

  it('changes nothing: SQLite compares the ids byte for byte already', async () => {
    await db.driver.insert().into('authz_assignment').values([row('s1', { type: 'user', id: 'dave' }), row('s2', { type: 'user', id: 'Dave' })]);
    const executor = db.driver as unknown as { executeOnDb(sql: string, bindings: unknown[], context: unknown): Promise<unknown> };
    const original = executor.executeOnDb.bind(executor);
    const seen: string[] = [];
    executor.executeOnDb = (sql, bindings, context) => {
      seen.push(sql);
      return original(sql, bindings, context);
    };
    try {
      const migration = new AuthzRbacBinaryIds_2026_11_26_00_00_00();
      await migration.down(db.driver);
      await migration.up(db.driver);
    } finally {
      executor.executeOnDb = original;
    }

    expect(seen).to.deep.equal([]);
    expect((await db.container.resolve(DbAssignmentStore).forSubjects([{ type: 'user', id: 'dave' }], AT)).map((a) => a.id)).to.deep.equal(['s1']);
  });
});
