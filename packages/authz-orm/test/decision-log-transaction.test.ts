import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';

import { DecisionLogTap, TRUE } from '@spinajs/authz';
import type { Decision, Principal } from '@spinajs/authz';
import type { OrmDriver } from '@spinajs/orm';

import { AUDIT_CONNECTION, AUDIT_TABLE, AuthzAuditSubject_2026_12_03_00_00_00, AuthzAudit_2026_10_01_00_00_00, AuthzDecisionLogFacts_2026_11_06_00_00_00, AuthzDecisionLogTenant_2026_11_26_00_00_00, AuthzDecisionLog_2026_11_04_00_00_00, DECISION_LOG_TABLE, DbDecisionAudit, DbDecisionLog } from '../src/audit/index.js';
import { TestDb } from './support/db.js';
import type { Dialect } from './support/db.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

class Rollback extends Error {}

const alice: Principal = { type: 'user', id: 'alice', authenticated: true, source: 'test', attributes: {} };

describe('authz-orm decision log and audit: an open transaction on their connection', function () {
  this.timeout(120000);

  for (const dialect of ['sqlite', 'pglite', 'postgres', 'mysql'] as const satisfies readonly Dialect[]) {
    describe(dialect, () => {
      let db: TestDb;
      let driver: OrmDriver;
      const log = new AuthzDecisionLog_2026_11_04_00_00_00();
      const audit = new AuthzAudit_2026_10_01_00_00_00();

      const column = async (name: string, table: string) => ((await db.raw(`SELECT ${name} AS v FROM ${table} ORDER BY ${name}`, [], dialect)) as { v: string }[]).map((r) => r.v);

      const deny = (tap: DecisionLogTap, id: string) => {
        const resource = { type: 'doc', id };
        const decision: Decision = { allowed: false, permission: 'doc:read', resource, principal: alice, residual: TRUE, fields: { read: [], write: [] }, roles: {}, domain: 'root' };
        tap.onDecision({ principal: alice, permission: 'doc:read', resource }, decision, { env: {}, attributes: [], relations: [], modelVersions: {} }, { cached: false, durationMs: 1 });
      };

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

      it('a batch flushed inside a transaction that rolls back is kept', async () => {
        const tap = new DecisionLogTap({ domain: 'root', sink: new DbDecisionLog(), mode: 'deny', allowSampleRate: 0, captureInputs: false, batch: { size: 2, flushMs: 60_000 }, log: { error: () => undefined } });
        deny(tap, 'other-request');
        const rolledBack = driver.transaction(async () => {
          deny(tap, 'this-request');
          await db.raw('SELECT 1', [], dialect);
          throw new Rollback();
        });
        await expect(rolledBack).to.be.rejectedWith(Rollback);
        await tap.flush();
        expect(await column('resource', DECISION_LOG_TABLE)).to.deep.equal(['doc:other-request', 'doc:this-request']);
      });

      it('a denial is kept when the transaction rolls back, an admin entry is not', async () => {
        const entries = new DbDecisionAudit();
        let denial: Promise<void> | undefined;
        const rolledBack = driver.transaction(async () => {
          denial = entries.record({ kind: 'deny', principal: { type: 'user', id: 'alice' }, permission: 'doc:read' });
          await entries.record({ kind: 'admin', principal: { type: 'user', id: 'root' }, command: { kind: 'assign' } });
          throw new Rollback();
        });
        await expect(rolledBack).to.be.rejectedWith(Rollback);
        await denial;
        expect(await column('kind', AUDIT_TABLE)).to.deep.equal(['deny']);
      });
    });
  }
});
