import { expect } from 'chai';
import 'mocha';

import type { OrmDriver } from '@spinajs/orm';

import { AUDIT_CONNECTION, AUDIT_TABLE, AuthzAuditSubject_2026_12_03_00_00_00, AuthzAudit_2026_10_01_00_00_00, DbDecisionAudit } from '../src/audit/index.js';
import { TestDb } from './support/db.js';

describe('authz-orm DbDecisionAudit: a text the database cannot store', function () {
  this.timeout(120000);

  for (const dialect of ['sqlite', 'pglite'] as const) {
    describe(dialect, () => {
      let db: TestDb;
      let driver: OrmDriver;
      let errors: unknown[];
      let audit: DbDecisionAudit;
      const migration = new AuthzAudit_2026_10_01_00_00_00();
      const rows = async () => (await db.raw(`SELECT * FROM ${AUDIT_TABLE} ORDER BY permission`, [], dialect)) as Record<string, string>[];

      before(async () => {
        db = await TestDb.open({ pglite: dialect === 'pglite' });
        driver = db.driver(dialect);
        db.orm.Connections.set(AUDIT_CONNECTION, driver);
      });

      beforeEach(async () => {
        await migration.down(driver);
        await migration.up(driver);
        await new AuthzAuditSubject_2026_12_03_00_00_00().up(driver);
        await db.orm.reloadTableInfo();
        errors = [];
        audit = new DbDecisionAudit({ error: (fields: unknown) => void errors.push(fields), warn: () => undefined });
      });

      after(async () => {
        await migration.down(driver);
        db.orm.Connections.delete(AUDIT_CONNECTION);
        await db.close();
      });

      it('keeps a record with a NUL in any of its texts', async () => {
        await audit.record({ kind: 'explain', principal: { type: 'user', id: 'a\0' }, subject: { type: 'user', id: '\0b' }, permission: 'doc:\0', resource: { type: 'doc', id: 'a\0b' }, reason: '5%\0', trace: { domain: 'ro\0ot', algorithm: 'deny-overrides', models: [], votes: [], steps: [], durationMs: 1 } });

        expect(errors).to.deep.equal([]);
        const [row] = await rows();
        const texts = { principal: 'user:a\0', subject: 'user:\0b', permission: 'doc:\0', resource: 'doc:a\0b', reason: '5%\0' };
        const escaped = { principal: '%nul:user:a%00', subject: '%nul:user:%00b', permission: '%nul:doc:%00', resource: '%nul:doc:a%00b', reason: '%nul:5%25%00' };
        expect(row).to.include(dialect === 'pglite' ? escaped : texts);
        expect(JSON.parse(row.trace)).to.have.property('domain', 'ro\0ot');
      });

      it('keeps ids apart that look alike, and cuts the stored text to its column', async () => {
        const ids = ['a\0b', 'a%00b', `\0${'x'.repeat(300)}`];
        for (const [i, id] of ids.entries()) await audit.record({ kind: 'deny', principal: { type: 'user', id: 'u' }, permission: `p:${i}`, resource: { type: 'doc', id } });

        expect(errors).to.deep.equal([]);
        const resources = (await rows()).map((r) => r.resource);
        expect(resources.slice(0, 2)).to.deep.equal([dialect === 'pglite' ? '%nul:doc:a%00b' : 'doc:a\0b', 'doc:a%00b']);
        expect(resources[2]).to.have.length(255);
      });
    });
  }
});
