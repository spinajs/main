import * as chai from 'chai';
import 'mocha';
import sinon from 'sinon';

import type { ModelBase, OrmDriver } from '@spinajs/orm';

import { AncestorsVerifyCommand } from '../../src/cli/commands/ancestors-verify.js';
import { AccessResource, Parent } from '../../src/index.js';
import { TestDb } from '../support/db.js';
import type { Dialect } from '../support/db.js';
import { ancestorLinks, createAncestorTable, dropAncestorTable, insertLinks } from '../support/ancestors.js';

const expect = chai.expect;

type M = typeof ModelBase & { insert(v: object | object[]): Promise<unknown> };

function gate(): { wait: Promise<void>; open: () => void } {
  let open = (): void => undefined;
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
}

/** Resolves with the error message, or 'ok': a promise the test awaits later must not reject unhandled. */
const settled = (p: PromiseLike<unknown>): Promise<string> => Promise.resolve(p).then(
  () => 'ok',
  (e: unknown) => (e instanceof Error ? e.message : String(e)),
);

/** Sessions of the test's own database that wait on a lock (see rebuild-concurrent.test.ts). */
const LOCK_WAITERS = new Map<Dialect, string>([
  ['postgres', `SELECT COUNT(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`],
  ['mysql', `SELECT COUNT(DISTINCT t.PROCESSLIST_ID) AS n FROM performance_schema.data_lock_waits w JOIN performance_schema.threads t ON t.THREAD_ID = w.REQUESTING_THREAD_ID WHERE t.PROCESSLIST_DB = DATABASE()`],
]);

describe('inserts of rows under one parent', function () {
  this.timeout(120000);
  let db: TestDb;
  const reachable = new Set<Dialect>(['sqlite']);

  before(async () => {
    if (await TestDb.postgresReachable()) reachable.add('postgres');
    if (await TestDb.mysqlReachable()) reachable.add('mysql');
    db = await TestDb.open({ postgres: reachable.has('postgres'), mysql: reachable.has('mysql') });
  });

  after(async () => {
    await db?.close();
  });

  for (const dialect of ['sqlite', 'postgres', 'mysql'] as const satisfies readonly Dialect[]) {
    describe(dialect, () => {
      let stubs: sinon.SinonStub[];
      let out: string[];
      let Task: M;
      let driver: OrmDriver;

      before(function () {
        if (!reachable.has(dialect)) this.skip();
      });

      beforeEach(async () => {
        await createAncestorTable(db, dialect);
        out = [];
        stubs = [sinon.stub(console, 'log').callsFake((...a: unknown[]) => void out.push(a.join(' '))), sinon.stub(console, 'error').callsFake((...a: unknown[]) => void out.push(a.join(' ')))];
        driver = db.driver(dialect);
        const text = dialect === 'mysql' ? 'VARCHAR(64)' : 'TEXT';
        const Project = (await db.define({ name: 'Project', columns: { org_id: text }, decorate: (c, p) => { AccessResource('project')(c); Parent('org')(p, 'org_id'); } }, dialect)) as M;
        Task = (await db.define({ name: 'Task', columns: { project_id: text }, decorate: (c, p) => { AccessResource('task')(c); Parent('project')(p, 'project_id'); } }, dialect)) as M;
        await Project.insert({ id: 'p1', org_id: 'o1' });
      });

      afterEach(async () => {
        for (const s of stubs) s.restore();
        process.exitCode = undefined;
        await db.clear();
        await dropAncestorTable(db, dialect);
      });

      /** What authz:ancestors-verify reports beyond "ok". */
      const drift = async (): Promise<string[]> => {
        out.length = 0;
        await Object.assign(new AncestorsVerifyCommand(), { Orm: db.orm }).execute();
        process.exitCode = undefined;
        return out.filter((l) => !l.endsWith(': ok'));
      };

      it('a plain insert of an id that still has ancestor rows from an untracked delete replaces them', async () => {
        await insertLinks(driver, ['task:t9>project:pX@1', 'task:t9>project:p1@1']);
        expect(await settled(Task.insert({ id: 't9', project_id: 'p1' }))).to.equal('ok');
        expect((await ancestorLinks(driver)).filter((l) => l.startsWith('task:t9>'))).to.deep.equal(['task:t9>org:o1@2', 'task:t9>project:p1@1']);
      });

      it('two transactions inserting under one parent both commit, also when one inserts again while the other waits', async function () {
        // One writer: B would only queue behind A.
        if (dialect === 'sqlite') this.skip();
        const reached = gate();
        const go = gate();
        const a = settled(
          driver.transaction(async () => {
            try {
              await Task.insert({ id: 't1', project_id: 'p1' });
            } finally {
              reached.open();
            }
            await go.wait;
            await Task.insert({ id: 't3', project_id: 'p1' });
          }),
        );
        let b: Promise<string> = Promise.resolve('not started');
        try {
          await reached.wait;
          b = settled(driver.transaction(async () => void (await Task.insert({ id: 't2', project_id: 'p1' }))));
          let ended = false;
          void b.then(() => (ended = true));
          const deadline = Date.now() + 30000;
          while (!ended && Number(((await db.raw(LOCK_WAITERS.get(dialect) ?? 'SELECT 0 AS n', [], dialect)) as { n: unknown }[])[0].n) === 0) {
            if (Date.now() > deadline) throw new Error('B neither waits on a lock nor ends after 30 s');
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          go.open();
          expect(await Promise.all([a, b])).to.deep.equal(['ok', 'ok']);
        } finally {
          go.open();
          await Promise.all([a, b]);
        }
        expect((await ancestorLinks(driver)).filter((l) => l.startsWith('task:'))).to.deep.equal([
          'task:t1>org:o1@2',
          'task:t1>project:p1@1',
          'task:t2>org:o1@2',
          'task:t2>project:p1@1',
          'task:t3>org:o1@2',
          'task:t3>project:p1@1',
        ]);
        expect(await drift()).to.deep.equal([]);
      });
    });
  }
});
