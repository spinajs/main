import { expect } from 'chai';
import 'mocha';
import * as sinon from 'sinon';

import { DecisionLog } from '@spinajs/authz';
import type { AuthzLog, DecisionRecord, Principal } from '@spinajs/authz';
import { StaticModel, testHost } from '@spinajs/authz-testing';
import type { OrmDriver } from '@spinajs/orm';

import { AUDIT_CONNECTION, AuthzDecisionLogFacts_2026_11_06_00_00_00, AuthzDecisionLogTenant_2026_11_26_00_00_00, AuthzDecisionLog_2026_11_04_00_00_00, AuthzDecisionLogEntry, DECISION_LOG_TABLE, DbDecisionLog, readDecisionRecord } from '../src/audit/index.js';
import { TestDb } from './support/db.js';
import type { Dialect } from './support/db.js';

const alice: Principal = { type: 'user', id: 'alice', authenticated: true, source: 'test', attributes: {} };

const idOf = (n: number): string => `0192f0c4-7a10-7c3e-9b2a-${String(n).padStart(12, '0')}`;

const record = (n: number, over: Partial<DecisionRecord> = {}): DecisionRecord => ({
  id: idOf(n),
  at: '2026-11-04T10:00:00.000Z',
  domain: 'root',
  principal: 'user:alice',
  permission: 'doc:read',
  resource: { type: 'doc', id: 'd1' },
  allowed: false,
  reason: 'no_access',
  cached: false,
  policyHash: 'unknown',
  modelVersions: { rbac: 'v1' },
  inputsHash: 'a'.repeat(64),
  ...over,
});

describe('authz-orm DbDecisionLog: a record the database refuses', function () {
  this.timeout(120000);

  for (const dialect of ['sqlite', 'pglite'] as const satisfies readonly Dialect[]) {
    describe(dialect, () => {
      let db: TestDb;
      let driver: OrmDriver;
      let errors: { count?: unknown }[];
      let sink: DbDecisionLog;
      const migrations = [new AuthzDecisionLog_2026_11_04_00_00_00(), new AuthzDecisionLogFacts_2026_11_06_00_00_00(), new AuthzDecisionLogTenant_2026_11_26_00_00_00()];
      const log: Pick<AuthzLog, 'error'> = { error: (fields: unknown) => void errors.push(fields as { count?: unknown }) };

      const rows = async () => (await db.raw(`SELECT * FROM ${DECISION_LOG_TABLE} ORDER BY id`, [], dialect)) as { id: string; resource: string; reason: string }[];
      const ids = async () => (await rows()).map((r) => r.id);

      before(async () => {
        db = await TestDb.open({ pglite: dialect === 'pglite' });
        driver = db.driver(dialect);
        db.orm.Connections.set(AUDIT_CONNECTION, driver);
      });

      beforeEach(async () => {
        await migrations[0].down(driver);
        for (const m of migrations) await m.up(driver);
        await db.orm.reloadTableInfo();
        errors = [];
        sink = new DbDecisionLog(log);
      });

      after(async () => {
        await migrations[0].down(driver);
        db.orm.Connections.delete(AUDIT_CONNECTION);
        await db.close();
      });

      it('a denial for an id with a NUL, on a type without a model, does not lose the denials logged with it', async () => {
        const config = testHost.config();
        const name = `dlognul${dialect}`;
        const ds = await testHost.domains();
        config.set(['authz', 'domains', name], { permissions: { 'ldoc:read': { types: ['ldoc'] } }, combine: { default: { algorithm: 'deny-overrides', models: ['m1'] } }, cache: { maxEntries: 0 } });
        const batch = config.get<unknown>(['authz', 'decisionLog']);
        config.set(['authz', 'decisionLog'], { batch: { size: 3 } });
        const container = ds.create(name, 'root');
        try {
          testHost.activate(container, name, new StaticModel({ name: 'm1', votes: {} }));
          container.register(DbDecisionLog).as(DecisionLog);
          const authz = await ds.service(name);
          const denied: string[] = [];
          const deny = async (principal: Principal, id: string) => {
            const decision = await authz.check({ principal, permission: 'ldoc:read', resource: { type: 'ldoc', id } });
            expect(decision.allowed).to.equal(false);
            denied.push(decision.id!);
          };
          await deny(alice, 'x1');
          await deny(alice, 'a\0b');
          await deny({ ...alice, id: 'al\0ice' }, 'x3');
          for (let i = 0; i < 40 && (await rows()).length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 50));

          expect(await ids()).to.have.members(denied);
          expect((await readDecisionRecord(denied[1]))?.record.resource).to.deep.equal({ type: 'ldoc', id: 'a\0b' });
          expect((await readDecisionRecord(denied[2]))?.record.principal).to.equal('user:al\0ice');
        } finally {
          await container.dispose();
          config.unset(['authz', 'domains', name]);
          if (batch === undefined) config.unset(['authz', 'decisionLog']);
          else config.set(['authz', 'decisionLog'], batch);
        }
      });

      it('keeps a NUL in any text of a record and reads it back', async () => {
        const nul = record(1, {
          domain: 'ro\0ot',
          principal: 'user:al\0ice',
          actor: 'agent:\0',
          permission: 'doc:re\0ad',
          resource: { type: 'd\0oc', id: '50%\0' },
          reason: 'no\0access',
          policyHash: 'v\0a',
          tenant: 'ac\0me',
          traceId: 't\0a',
          spanId: 's\0a',
          inputsHash: 'h\0a',
          modelVersions: { 'rb\0ac': 'v\0a' },
          facts: { principal: { type: 'user', id: 'al\0ice' } },
          inputs: { env: { q: 'a\0b' }, attributes: [], relations: [], modelVersions: {}, principalState: 'user:al\0ice', actorState: null },
        });
        await sink.write([record(0), nul, record(2)]);

        expect(errors).to.deep.equal([]);
        expect(await ids()).to.deep.equal([idOf(0), idOf(1), idOf(2)]);
        expect(await readDecisionRecord(idOf(1))).to.deep.equal({ record: nul, truncated: [] });
      });

      it('no two texts share a stored form', async () => {
        const texts = ['a\0b', 'a%00b', 'a%2500b', '%nul:a%00b', '%nul:a\0b', '%nul:', '\0', 'nul:a%00b'];
        await sink.write(texts.map((text, n) => record(n, { resource: { type: 'doc', id: text }, reason: text })));

        const stored = await rows();
        for (const column of ['resource', 'reason'] as const) expect(new Set(stored.map((r) => r[column])).size, column).to.equal(texts.length);
        for (const [n, text] of texts.entries()) {
          const read = (await readDecisionRecord(idOf(n)))!.record;
          expect([read.resource.id, read.reason]).to.deep.equal([text, text]);
        }
        // What a person reads in the table.
        expect(stored[0].resource).to.equal(dialect === 'pglite' ? '%nul:doc:a%00b' : 'doc:a\0b');
        expect(stored[1].resource).to.equal('doc:a%00b');
      });

      it('a long key with a NUL is cut and reported as cut', async () => {
        await sink.write([record(0, { resource: { type: 'doc', id: `\0${'x'.repeat(300)}` } })]);

        const read = await readDecisionRecord(idOf(0));
        expect(read?.truncated).to.deep.equal(['resource']);
        expect(read?.record.resource.id).to.match(/^\0x+$/);
      });

      it('a record the database refuses is dropped alone', async () => {
        await sink.write([record(1)]);
        await sink.write([record(0), record(1), record(2)]);

        expect(await ids()).to.deep.equal([idOf(0), idOf(1), idOf(2)]);
        expect(errors.map((e) => e.count)).to.deep.equal([1]);
      });

      if (dialect === 'pglite') {
        it('a record too long for a column is dropped alone', async () => {
          await sink.write([record(0), record(1, { inputsHash: 'a'.repeat(65) }), record(2)]);

          expect(await ids()).to.deep.equal([idOf(0), idOf(2)]);
          expect(errors.map((e) => e.count)).to.deep.equal([1]);
        });
      }

      it('a batch that fails for another reason than its rows is not tried again', async () => {
        await migrations[0].down(driver);
        const insert = sinon.spy(AuthzDecisionLogEntry, 'insert');
        try {
          await sink.write([record(0), record(1), record(2)]);
          expect(insert.callCount).to.equal(1);
        } finally {
          insert.restore();
        }
        expect(errors.map((e) => e.count)).to.deep.equal([3]);
      });
    });
  }
});
