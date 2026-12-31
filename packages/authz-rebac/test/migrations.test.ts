import * as chai from 'chai';
import 'mocha';

import { AuthzRebacCaveats_2026_11_06_00_00_00 } from '../src/migrations/AuthzRebacCaveats_2026_11_06_00_00_00.js';
import { bootDb, rawQuery } from './support/db.js';
import type { TestDb } from './support/db.js';

const expect = chai.expect;

describe('AuthzRebacCaveats migration', function () {
  this.timeout(120000);

  const migration = new AuthzRebacCaveats_2026_11_06_00_00_00();
  let db: TestDb;

  const columns = async () => (await db.driver.schema().tableInfo('authz_rebac_tuple')).map((c) => c.Name);

  beforeEach(async () => {
    db = await bootDb('sqlite');
  });

  afterEach(async () => {
    await db.dispose();
  });

  it('down drops the caveat columns and up adds them again', async () => {
    await migration.down(db.driver);
    expect(await columns()).to.not.include.any.members(['caveat', 'caveat_key', 'caveat_context']);

    await migration.up(db.driver);
    expect(await columns()).to.include.members(['caveat', 'caveat_key', 'caveat_context']);
  });

  it('down refuses while a conditional tuple exists', async () => {
    await rawQuery(
      db.driver,
      `INSERT INTO authz_rebac_tuple (tuple_key, namespace, object_id, relation, subject_key, subject_type, subject_id, subject_relation, created_at, caveat) VALUES ('k', 'doc', '1', 'viewer', 'user:1', 'user', '1', '', '2026-01-01', 'office_hours')`,
      [],
    );

    const error = await migration.down(db.driver).then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(error).to.be.instanceOf(Error);
    expect(String(error)).to.include('AuthzRebacCaveats_2026_11_06_00_00_00');
    expect(await columns()).to.include('caveat');
  });
});
