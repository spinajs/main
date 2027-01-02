import * as chai from 'chai';
import 'mocha';
import { DateTime } from 'luxon';

import { AUTHZ_POLICY_TABLE, PolicyRecord } from '../../src/index.js';
import type { PolicyValues } from '../../src/index.js';
import { DB_KINDS, bootDb, rawQuery } from '../support/db.js';
import type { TestDb } from '../support/db.js';

const expect = chai.expect;

const CREATED = DateTime.fromISO('2026-10-01T12:00:00.250Z');
const EXPIRES = DateTime.fromISO('2026-12-01T00:00:00.000Z');

const FULL: PolicyValues = { id: 'full', effect: 'deny', permissions: ['file:read', 'file:write'], resource_types: ['file'], principal_types: ['user'], actor_types: ['agent'], scope_type: 'org', scope_id: 'o1', condition: { attr: 'resource.status', eq: 'locked' }, fields: { hide: ['email'] }, reason: 'locked', priority: 100, expires_at: EXPIRES, created_by: 'user:alice', created_at: CREATED };
const BARE: PolicyValues = { id: 'bare', effect: 'permit', permissions: ['file:read'], resource_types: null, principal_types: null, actor_types: null, scope_type: '$global', scope_id: '', condition: null, fields: null, reason: null, priority: null, expires_at: null, created_by: null, created_at: CREATED };

for (const kind of DB_KINDS) {
  describe(`authz-abac: PolicyRecord (${kind})`, function () {
    this.timeout(60_000);

    let db: TestDb;

    before(async function () {
      db = await bootDb(this, kind, 'policy_record');
    });

    after(async () => {
      await db?.dispose();
    });

    beforeEach(async () => {
      await db.driver.del().from(AUTHZ_POLICY_TABLE).where(true);
    });

    it('hydrates JSON columns as values, datetimes as DateTime and priority as a number', async () => {
      await PolicyRecord.insert(FULL);

      const [row] = await PolicyRecord.where('id', 'full');
      expect(row.permissions).to.deep.equal(['file:read', 'file:write']);
      expect(row.resource_types).to.deep.equal(['file']);
      expect(row.principal_types).to.deep.equal(['user']);
      expect(row.actor_types).to.deep.equal(['agent']);
      expect(row.condition).to.deep.equal({ attr: 'resource.status', eq: 'locked' });
      expect(row.fields).to.deep.equal({ hide: ['email'] });
      expect(row.priority).to.equal(100);
      expect(DateTime.isDateTime(row.expires_at)).to.equal(true);
      expect(row.expires_at.toMillis()).to.equal(EXPIRES.toMillis());
      expect(row.created_at.toMillis()).to.equal(CREATED.toMillis());
    });

    it('writes null as SQL NULL and reads it back as null', async () => {
      await PolicyRecord.insert(BARE);

      const [raw] = await rawQuery(db.driver, `SELECT resource_types, principal_types, actor_types, condition, fields, reason, priority, expires_at, created_by FROM ${AUTHZ_POLICY_TABLE} WHERE id = 'bare'`);
      expect(raw).to.deep.equal({ resource_types: null, principal_types: null, actor_types: null, condition: null, fields: null, reason: null, priority: null, expires_at: null, created_by: null });
      const [row] = await PolicyRecord.where('id', 'bare');
      expect([row.resource_types, row.principal_types, row.actor_types, row.condition, row.fields, row.reason, row.priority, row.expires_at, row.created_by]).to.deep.equal([null, null, null, null, null, null, null, null, null]);
    });
  });
}
