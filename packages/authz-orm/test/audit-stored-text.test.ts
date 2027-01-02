import { expect } from 'chai';
import 'mocha';

import type { DecisionRecord } from '@spinajs/authz';
import type { OrmDriver } from '@spinajs/orm';

import { AUDIT_CONNECTION, AUDIT_TABLE, AuthzAuditSubject_2026_12_03_00_00_00, AuthzAudit_2026_10_01_00_00_00, AuthzDecisionLogFacts_2026_11_06_00_00_00, AuthzDecisionLogTenant_2026_11_26_00_00_00, AuthzDecisionLog_2026_11_04_00_00_00, DbDecisionAudit, DbDecisionLog, readDecisionRecord } from '../src/audit/index.js';
import { TestDb } from './support/db.js';
import type { Dialect } from './support/db.js';

const idOf = (n: number): string => `0192f0c4-7a10-7c3e-9b2a-${String(n).padStart(12, '0')}`;

const denied = (n: number, id: string): DecisionRecord => ({
  id: idOf(n),
  at: '2026-11-04T10:00:00.000Z',
  domain: 'root',
  principal: 'user:alice',
  permission: 'doc:read',
  resource: { type: 'doc', id },
  allowed: false,
  reason: 'no_access',
  cached: false,
  policyHash: 'unknown',
  modelVersions: {},
  inputsHash: 'a'.repeat(64),
});

describe('authz-orm audit and decision log: a NUL character in a text', function () {
  this.timeout(120000);

  for (const dialect of ['sqlite', 'pglite', 'postgres', 'mysql'] as const satisfies readonly Dialect[]) {
    describe(dialect, () => {
      let db: TestDb;
      let driver: OrmDriver;
      const log = new AuthzDecisionLog_2026_11_04_00_00_00();
      const audit = new AuthzAudit_2026_10_01_00_00_00();

      before(async function () {
        const reachable = dialect === 'postgres' ? await TestDb.postgresReachable() : dialect === 'mysql' ? await TestDb.mysqlReachable() : true;
        if (!reachable) return this.skip();
        db = await TestDb.open({ postgres: dialect === 'postgres', pglite: dialect === 'pglite', mysql: dialect === 'mysql' });
        driver = db.driver(dialect);
        db.orm.Connections.set(AUDIT_CONNECTION, driver);
        for (const m of [log, new AuthzDecisionLogFacts_2026_11_06_00_00_00(), new AuthzDecisionLogTenant_2026_11_26_00_00_00(), audit, new AuthzAuditSubject_2026_12_03_00_00_00()]) await m.up(driver);
        await db.orm.reloadTableInfo();
      });

      after(async () => {
        if (!db) return;
        await log.down(driver);
        await audit.down(driver);
        db.orm.Connections.delete(AUDIT_CONNECTION);
        await db.close();
      });

      it('is stored as U+FFFD in the decision log', async () => {
        await new DbDecisionLog().write([denied(1, 'd1'), denied(2, 'a\0b'), denied(3, `${'x'.repeat(250)}\0yz`)]);
        const ids = [];
        for (const n of [1, 2, 3]) ids.push((await readDecisionRecord(idOf(n)))?.record.resource.id);
        expect(ids).to.deep.equal(['d1', 'a\uFFFDb', `${'x'.repeat(250)}\uFFFD`]);
      });

      it('is stored as U+FFFD in an audit entry', async () => {
        await new DbDecisionAudit().record({ kind: 'deny', principal: { type: 'user', id: 'al\0ice' }, permission: 'doc:read', resource: { type: 'doc', id: 'a\0b' }, reason: 'no\0access' });
        const rows = (await db.raw(`SELECT principal, resource, reason FROM ${AUDIT_TABLE}`, [], dialect)) as Record<string, unknown>[];
        expect(rows.map((r) => ({ ...r }))).to.deep.equal([{ principal: 'user:al\uFFFDice', resource: 'doc:a\uFFFDb', reason: 'no\uFFFDaccess' }]);
      });
    });
  }
});
