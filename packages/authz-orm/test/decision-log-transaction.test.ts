import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { AsyncLocalStorage } from 'node:async_hooks';
import * as sinon from 'sinon';

import { DecisionAudit, DecisionLog } from '@spinajs/authz';
import type { AuthzService, Principal } from '@spinajs/authz';
import { StaticModel, testHost } from '@spinajs/authz-testing';
import { ConnectionSessionSettings } from '@spinajs/orm';
import type { OrmDriver, SessionSettings } from '@spinajs/orm';

import { AUDIT_CONNECTION, AUDIT_TABLE, AuthzAuditSubject_2026_12_03_00_00_00, AuthzAuditEntry, AuthzAudit_2026_10_01_00_00_00, AuthzDecisionLogFacts_2026_11_06_00_00_00, AuthzDecisionLogTenant_2026_11_26_00_00_00, AuthzDecisionLog_2026_11_04_00_00_00, DECISION_LOG_TABLE, DbDecisionAudit, DbDecisionLog, DbDecisionLogReader } from '../src/audit/index.js';
import { TestDb } from './support/db.js';
import type { Dialect } from './support/db.js';

const alice: Principal = { type: 'user', id: 'alice', authenticated: true, source: 'test', attributes: {} };

const seen = new AsyncLocalStorage<string>();

// Answers only inside seen.run(): the column default below records what the insert's transaction was given.
class SeenSetting extends ConnectionSessionSettings {
  settings(): Promise<SessionSettings | undefined> {
    const value = seen.getStore();
    return Promise.resolve(value === undefined ? undefined : { 'app.seen': value });
  }
}

chai.use(chaiAsPromised);
const expect = chai.expect;

class Rollback extends Error {}

describe('authz-orm decision log and audit: a check inside an open transaction', function () {
  this.timeout(120000);

  for (const dialect of ['sqlite', 'pglite'] as const satisfies readonly Dialect[]) {
    describe(dialect, () => {
      let db: TestDb;
      let driver: OrmDriver;
      let n = 0;
      const migrations = [new AuthzDecisionLog_2026_11_04_00_00_00(), new AuthzDecisionLogFacts_2026_11_06_00_00_00(), new AuthzDecisionLogTenant_2026_11_26_00_00_00()];
      const audit = [new AuthzAudit_2026_10_01_00_00_00(), new AuthzAuditSubject_2026_12_03_00_00_00()];

      const count = async (table: string) => Number(((await db.raw(`SELECT COUNT(*) AS n FROM ${table}`, [], dialect)) as { n: number | string }[])[0].n);
      const until = async (table: string, rows: number) => {
        for (let i = 0; i < 60 && (await count(table)) < rows; i++) await new Promise((resolve) => setTimeout(resolve, 50));
        return count(table);
      };

      /** A domain whose checks of `ldoc:read` are denied, with the decision log (and with `withAudit` the audit) on the database. */
      const withDomain = async (batch: { size: number; flushMs?: number }, fn: (authz: AuthzService, dispose: () => Promise<void>) => Promise<void>, withAudit = false) => {
        const config = testHost.config();
        const name = `dlogtx${dialect}${++n}`;
        const ds = await testHost.domains();
        config.set(['authz', 'domains', name], {
          permissions: { 'ldoc:read': { types: ['ldoc'] } },
          combine: { default: { algorithm: 'deny-overrides', models: ['m1'] } },
          cache: { maxEntries: 0 },
          ...(withAudit ? { audit: { denials: true } } : {}),
        });
        const before = config.get<unknown>(['authz', 'decisionLog']);
        config.set(['authz', 'decisionLog'], { batch: { flushMs: 60000, ...batch } });
        const container = ds.create(name, 'root');
        let disposed = false;
        const dispose = async () => {
          if (!disposed) await container.dispose();
          disposed = true;
        };
        try {
          testHost.activate(container, name, new StaticModel({ name: 'm1', votes: {} }));
          container.register(DbDecisionLog).as(DecisionLog);
          if (withAudit) container.register(DbDecisionAudit).as(DecisionAudit);
          await fn(await ds.service(name), dispose);
        } finally {
          await dispose();
          config.unset(['authz', 'domains', name]);
          if (before === undefined) config.unset(['authz', 'decisionLog']);
          else config.set(['authz', 'decisionLog'], before);
        }
      };

      const deny = async (authz: AuthzService, principal: Principal = alice) => {
        const decision = await authz.check({ principal, permission: 'ldoc:read', resource: { type: 'ldoc', id: 'x' } });
        expect(decision.allowed).to.equal(false);
      };

      before(async () => {
        db = await TestDb.open({ pglite: dialect === 'pglite' });
        driver = db.driver(dialect);
        // The documented `authz-audit: default`: the log shares the application's connection.
        db.orm.Connections.set(AUDIT_CONNECTION, driver);
      });

      beforeEach(async () => {
        await migrations[0].down(driver);
        for (const m of migrations) await m.up(driver);
        await audit[0].down(driver);
        for (const m of audit) await m.up(driver);
        await db.orm.reloadTableInfo();
      });

      after(async () => {
        await migrations[0].down(driver);
        await audit[0].down(driver);
        db.orm.Connections.delete(AUDIT_CONNECTION);
        await db.close();
      });

      it('a batch flushed inside a transaction that rolls back keeps the denials of other requests', async () => {
        await withDomain({ size: 3 }, async (authz) => {
          await deny(authz, { ...alice, id: 'bob' });
          await deny(authz, { ...alice, id: 'carol' });
          const rolledBack = driver.transaction(async () => {
            await deny(authz);
            throw new Rollback();
          });
          await expect(rolledBack).to.be.rejectedWith(Rollback);

          expect(await until(DECISION_LOG_TABLE, 3)).to.equal(3);
        });
      });

      it('a transaction that goes on with work of its own after the check commits, and the batch is kept', async () => {
        await withDomain({ size: 1 }, async (authz) => {
          await driver.transaction(async () => {
            await deny(authz);
            await db.raw(`SELECT COUNT(*) AS n FROM ${DECISION_LOG_TABLE}`, [], dialect);
          });

          expect(await until(DECISION_LOG_TABLE, 1)).to.equal(1);
        });
      });

      it('the shutdown flush writes what a rolled back transaction buffered', async () => {
        await withDomain({ size: 100 }, async (authz, dispose) => {
          await expect(
            driver.transaction(async () => {
              await deny(authz);
              throw new Rollback();
            }),
          ).to.be.rejectedWith(Rollback);
          await dispose();

          expect(await count(DECISION_LOG_TABLE)).to.equal(1);
        });
      });

      it('the denial audit row of a check in a transaction that rolls back is kept', async () => {
        await withDomain(
          { size: 1 },
          async (authz) => {
            await expect(
              driver.transaction(async () => {
                await deny(authz);
                throw new Rollback();
              }),
            ).to.be.rejectedWith(Rollback);

            expect(await until(AUDIT_TABLE, 1)).to.equal(1);
          },
          true,
        );
      });

      it('an awaited audit record inside a transaction does not wait for that transaction', async () => {
        const sink = new DbDecisionAudit();
        await driver.transaction(async () => {
          await sink.record({ kind: 'runAs', principal: { type: 'user', id: 'alice' }, reason: 'support' });
        });

        expect(await until(AUDIT_TABLE, 1)).to.equal(1);
      });

      it('an awaited unscoped record inside a transaction does not wait for its insert, also on an engine with a pool', async () => {
        const sink = new DbDecisionAudit();
        const features = sinon.stub(driver, 'supportedFeatures').returns({ ...driver.supportedFeatures(), concurrentTransactions: true });
        let open: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => (open = resolve));
        const held = sinon.stub(AuthzAuditEntry.prototype, 'insert').callsFake(function (this: AuthzAuditEntry, ...args: Parameters<AuthzAuditEntry['insert']>) {
          return gate.then(() => held.wrappedMethod.apply(this, args));
        });
        try {
          await driver.transaction(async () => {
            await sink.record({ kind: 'unscoped', principal: { type: 'user', id: 'alice' }, reason: 'report', resource: { type: 'doc' } });
          });
          expect(await count(AUDIT_TABLE)).to.equal(0);
          open();
          expect(await until(AUDIT_TABLE, 1)).to.equal(1);
        } finally {
          held.restore();
          features.restore();
        }
      });

      it('an admin audit record joins the transaction of the change it records', async () => {
        const sink = new DbDecisionAudit();
        await expect(
          driver.transaction(async () => {
            await sink.record({ kind: 'admin', principal: { type: 'user', id: 'alice' }, permission: 'doc:read', command: { op: 'grant' } });
            throw new Rollback();
          }),
        ).to.be.rejectedWith(Rollback);

        expect(await count(AUDIT_TABLE)).to.equal(0);
      });

      it('the reader finds a principal with a NUL and gives a permission with a NUL back as it was', async () => {
        const reader = new DbDecisionLogReader();
        await new DbDecisionLog().write([
          {
            id: '0192f0c4-7a10-7c3e-9b2a-000000000001',
            at: '2026-11-04T10:00:00.000Z',
            domain: 'ro\0ot',
            principal: 'user:al\0ice',
            permission: 'doc:re\0ad',
            resource: { type: 'doc', id: 'd1' },
            allowed: false,
            cached: false,
            policyHash: 'unknown',
            modelVersions: {},
            inputsHash: 'a'.repeat(64),
          },
        ]);
        const range = { from: new Date('2026-11-04T00:00:00Z'), to: new Date('2026-11-05T00:00:00Z') };

        const found = await reader.list({ ...range, limit: 10, principal: 'user:al\0ice', permission: 'doc:re\0ad', domain: 'ro\0ot' });
        expect(found.map((r) => r.principal)).to.deep.equal(['user:al\0ice']);
        expect(Object.keys((await reader.summary({ ...range, domain: 'ro\0ot' })).byPermission)).to.deep.equal(['doc:re\0ad']);
      });

      if (dialect === 'pglite') {
        it('the write outside the transaction keeps the session settings of the check', async () => {
          await db.raw(`ALTER TABLE ${DECISION_LOG_TABLE} ADD COLUMN seen text DEFAULT current_setting('app.seen', true)`, [], dialect);
          driver.Container.register(SeenSetting).as(ConnectionSessionSettings);
          try {
            await withDomain({ size: 1 }, async (authz) => {
              await seen.run('acme', () =>
                driver.transaction(async () => {
                  await deny(authz);
                }),
              );
              expect(await until(DECISION_LOG_TABLE, 1)).to.equal(1);
            });
          } finally {
            driver.Container.unregister(ConnectionSessionSettings, SeenSetting);
          }

          const rows = (await db.raw(`SELECT seen FROM ${DECISION_LOG_TABLE}`, [], dialect)) as { seen: string | null }[];
          expect(rows.map((r) => r.seen)).to.deep.equal(['acme']);
        });
      }
    });
  }
});
