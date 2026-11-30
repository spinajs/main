import * as chai from 'chai';
import 'mocha';
import sinon from 'sinon';

import { SelectQueryBuilder } from '@spinajs/orm';
import type { ModelBase, OrmDriver } from '@spinajs/orm';

import { AUTHZ_RESOURCE_ANCESTOR_TABLE } from '../../src/ancestors/index.js';
import { CHAIN_LOCK_ROUNDS } from '../../src/ancestors/rebuild.js';
import { AncestorsVerifyCommand } from '../../src/cli/commands/ancestors-verify.js';
import { AccessResource, Parent } from '../../src/index.js';
import { TestDb } from '../support/db.js';
import type { Dialect } from '../support/db.js';
import { ancestorLinks, createAncestorTable, dropAncestorTable, insertLinks } from '../support/ancestors.js';

const expect = chai.expect;

type M = typeof ModelBase & { insert(v: object | object[]): Promise<unknown>; update(v: object): { where(...a: unknown[]): Promise<unknown> } };

function gate(): { wait: Promise<void>; open: () => void } {
  let open = (): void => undefined;
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
}

const outcome = (p: PromiseLike<unknown>): Promise<string> => Promise.resolve(p).then(
  () => 'ok',
  (e: unknown) => (e instanceof Error ? e.message : String(e)),
);

const LOCK_WAITERS = new Map<Dialect, string>([
  ['postgres', `SELECT COUNT(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`],
  ['mysql', `SELECT COUNT(DISTINCT t.PROCESSLIST_ID) AS n FROM performance_schema.data_lock_waits w JOIN performance_schema.threads t ON t.THREAD_ID = w.REQUESTING_THREAD_ID WHERE t.PROCESSLIST_DB = DATABASE()`],
]);

const EXPECTED_COUNTS: Record<number, { insert: number; move: number }> = {};

const report = (line: string): void => void process.stdout.write(`      measured ${line}\n`);

// A write of a row and a move of an ancestor above its parent: the chain of the row must be locked too.
describe('concurrent writes under a moving ancestor', function () {
  this.timeout(120000);
  let db: TestDb;
  const reachable = new Set<Dialect>();

  before(async () => {
    if (await TestDb.postgresReachable()) reachable.add('postgres');
    if (await TestDb.mysqlReachable()) reachable.add('mysql');
    db = await TestDb.open({ postgres: reachable.has('postgres'), mysql: reachable.has('mysql') });
  });

  after(async () => {
    await db?.close();
  });

  for (const dialect of ['postgres', 'mysql'] as const satisfies readonly Dialect[]) {
    describe(dialect, () => {
      let stubs: sinon.SinonStub[];
      let out: string[];
      let driver: OrmDriver;
      let Org: M;
      let Project: M;
      let Task: M;
      let Step: M;

      before(function () {
        if (!reachable.has(dialect)) this.skip();
      });

      beforeEach(async () => {
        await createAncestorTable(db, dialect);
        out = [];
        stubs = [sinon.stub(console, 'log').callsFake((...a: unknown[]) => void out.push(a.join(' '))), sinon.stub(console, 'error').callsFake((...a: unknown[]) => void out.push(a.join(' ')))];
        driver = db.driver(dialect);
        const text = dialect === 'mysql' ? 'VARCHAR(64)' : 'TEXT';
        Org = (await db.define({ name: 'Org', columns: { region_id: text }, decorate: (c, p) => { AccessResource('org')(c); Parent('region')(p, 'region_id'); } }, dialect)) as M;
        Project = (await db.define({ name: 'Project', columns: { org_id: text }, decorate: (c, p) => { AccessResource('project')(c); Parent('org')(p, 'org_id'); } }, dialect)) as M;
        Task = (await db.define({ name: 'Task', columns: { project_id: text }, decorate: (c, p) => { AccessResource('task')(c); Parent('project')(p, 'project_id'); } }, dialect)) as M;
        Step = (await db.define({ name: 'Step', columns: { task_id: text }, decorate: (c, p) => { AccessResource('step')(c); Parent('task')(p, 'task_id'); } }, dialect)) as M;
        await Org.insert([{ id: 'o1', region_id: 'r1' }, { id: 'o5', region_id: 'r5' }]);
        await Project.insert({ id: 'p1', org_id: 'o1' });
        await Task.insert([{ id: 't1', project_id: 'p1' }, { id: 't2', project_id: 'p1' }]);
      });

      afterEach(async () => {
        for (const s of stubs) s.restore();
        process.exitCode = undefined;
        await db.clear();
        await dropAncestorTable(db, dialect);
      });

      const drift = async (): Promise<string[]> => {
        out.length = 0;
        await Object.assign(new AncestorsVerifyCommand(), { Orm: db.orm }).execute();
        process.exitCode = undefined;
        return out.filter((l) => !l.endsWith(': ok'));
      };

      async function waiters(): Promise<number> {
        return Number(((await db.raw(LOCK_WAITERS.get(dialect) ?? 'SELECT 0 AS n', [], dialect)) as { n: unknown }[])[0].n);
      }

      async function untilWaitingOrDone(end: Promise<unknown>, what: string): Promise<'waited' | 'done'> {
        let ended = false;
        void end.then(() => (ended = true));
        const deadline = Date.now() + 30000;
        for (;;) {
          if (ended) return 'done';
          if ((await waiters()) >= 1) return 'waited';
          if (Date.now() > deadline) throw new Error(`${what}: neither waits on a lock nor ends after 30 s`);
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      }

      /** A holds `first` open in a transaction; `second` runs meanwhile; A commits once `second` waits or ended. */
      async function interleave(first: () => PromiseLike<unknown>, second: () => PromiseLike<unknown>) {
        const reached = gate();
        const release = gate();
        const a = outcome(
          driver.transaction(async () => {
            try {
              await first();
            } finally {
              reached.open();
            }
            await release.wait;
          }),
        );
        let b: Promise<string> = Promise.resolve('not started');
        try {
          await reached.wait;
          b = outcome(second());
          const how = await untilWaitingOrDone(b, 'the second write');
          release.open();
          return { a: await a, b: await b, waited: how === 'waited' };
        } finally {
          release.open();
          await Promise.all([a, b]);
        }
      }

      it('N1: an insert under a resource whose grandparent another transaction moves gets the new chain (insert held first)', async () => {
        const r = await interleave(() => Task.insert({ id: 't9', project_id: 'p1' }), () => Org.update({ region_id: 'r2' }).where('id', 'o1'));
        const links = (await ancestorLinks(driver)).filter((l) => l.startsWith('task:t9>'));
        const verify = await drift();
        report(`${dialect} N1 insert first: ${JSON.stringify(r)}, links ${JSON.stringify(links)}, verify ${JSON.stringify(verify)}`);
        expect([r.a, r.b]).to.deep.equal(['ok', 'ok']);
        expect(links).to.deep.equal(['task:t9>org:o1@2', 'task:t9>project:p1@1', 'task:t9>region:r2@3']);
        expect(verify).to.deep.equal([]);
      });

      it('N1: the same with the move held first', async () => {
        const r = await interleave(() => Org.update({ region_id: 'r2' }).where('id', 'o1'), () => Task.insert({ id: 't9', project_id: 'p1' }));
        const links = (await ancestorLinks(driver)).filter((l) => l.startsWith('task:t9>'));
        const verify = await drift();
        report(`${dialect} N1 move first: ${JSON.stringify(r)}, links ${JSON.stringify(links)}, verify ${JSON.stringify(verify)}`);
        expect([r.a, r.b]).to.deep.equal(['ok', 'ok']);
        expect(links).to.deep.equal(['task:t9>org:o1@2', 'task:t9>project:p1@1', 'task:t9>region:r2@3']);
        expect(verify).to.deep.equal([]);
      });

      it('N2: a move inside the subtree of a resource being moved, held open, gets the new chain', async () => {
        await Step.insert({ id: 's1', task_id: 't1' });
        const r = await interleave(() => Step.update({ task_id: 't2' }).where('id', 's1'), () => Project.update({ org_id: 'o5' }).where('id', 'p1'));
        const links = (await ancestorLinks(driver)).filter((l) => l.startsWith('step:s1>'));
        const verify = await drift();
        report(`${dialect} N2: ${JSON.stringify(r)}, links ${JSON.stringify(links)}, verify ${JSON.stringify(verify)}`);
        expect([r.a, r.b]).to.deep.equal(['ok', 'ok']);
        expect(links).to.deep.equal(['step:s1>org:o5@3', 'step:s1>project:p1@2', 'step:s1>region:r5@4', 'step:s1>task:t2@1']);
        expect(verify).to.deep.equal([]);
      });

      /** Holds the `nth` share-locked read of authz_resource_ancestor (a chain read) until `resume()`. */
      function pauseChainRead(nth: number): { reached: Promise<void>; resume: () => void; restore: () => void } {
        const reached = gate();
        const resume = gate();
        let seen = 0;
        const execute = driver.execute.bind(driver);
        const stub = sinon.stub(driver, 'execute').callsFake((...args: Parameters<OrmDriver['execute']>) => {
          const [query] = args;
          if (seen < nth && query instanceof SelectQueryBuilder && Reflect.get(query, '_table') === AUTHZ_RESOURCE_ANCESTOR_TABLE && query.RowLock === 'share' && ++seen === nth) {
            reached.open();
            return resume.wait.then(() => execute(...args));
          }
          return execute(...args);
        });
        return { reached: reached.wait, resume: resume.open, restore: () => stub.restore() };
      }

      // Accepted and documented: an insert holding its parent, about to lock the chain, and a move of the grandparent wait
      // for each other. The server ends one side (PostgreSQL the move, MySQL the insert); nothing is left half-written.
      it('D4: an insert under a resource whose grandparent moves at the same moment can end in a deadlock error, with no drift', async () => {
        // The insert pauses at its chain read, holding S on its parent.
        const pause = pauseChainRead(1);
        const atChain = { wait: pause.reached };
        const resume = { open: pause.resume };
        const stub = { restore: pause.restore };        let insert: Promise<string> = Promise.resolve('not started');
        let move: Promise<string> = Promise.resolve('not started');
        const started = Date.now();
        try {
          insert = outcome(driver.transaction(async () => void (await Task.insert({ id: 't9', project_id: 'p1' }))));
          const paused = await Promise.race([atChain.wait.then(() => true), insert.then(() => false)]);
          move = outcome(Org.update({ region_id: 'r2' }).where('id', 'o1'));
          const how = await untilWaitingOrDone(move, 'the move');
          resume.open();
          const results = { insert: await insert, move: await move, pausedAtChain: paused, moveWaitedForInsert: how === 'waited', ms: Date.now() - started };
          report(`${dialect} D4: ${JSON.stringify(results)}`);
          expect(paused, 'the insert reached its chain read').to.equal(true);
          const links = (await ancestorLinks(driver)).filter((l) => l.startsWith('task:t9>'));
          if (dialect === 'postgres') {
            expect(results.move).to.contain('deadlock detected');
            expect(results.insert).to.equal('ok');
            expect(links).to.deep.equal(['task:t9>org:o1@2', 'task:t9>project:p1@1', 'task:t9>region:r1@3']);
          } else {
            expect(results.insert).to.contain('Deadlock found');
            expect(results.move).to.equal('ok');
            expect(links).to.deep.equal([]);
          }
          expect(await drift()).to.deep.equal([]);
        } finally {
          resume.open();
          stub.restore();
          await Promise.all([insert, move]);
        }
      });

      it('a chain that keeps changing while it is locked fails the write loudly once the re-read bound is reached', async function () {
        // An ancestor row written by raw SQL between the rounds; on MySQL the first round's share-locked range read holds a
        // gap lock that makes that insert wait for the write, so the interleaving cannot be built there.
        if (dialect !== 'postgres') this.skip();
        const pause = pauseChainRead(2);
        let insert: Promise<string> = Promise.resolve('not started');
        const rounds = CHAIN_LOCK_ROUNDS.max;
        CHAIN_LOCK_ROUNDS.max = 1;
        try {
          insert = outcome(driver.transaction(async () => void (await Task.insert({ id: 't9', project_id: 'p1' }))));
          await Promise.race([pause.reached, insert.then((r) => Promise.reject(new Error(`the insert ended before its second chain read: ${r}`)))]);
          await insertLinks(db.driver(dialect), ['project:p1>region:r9@2']);
          pause.resume();
          expect(await insert).to.contain('kept changing while a write locked them; retry the write');
          expect((await ancestorLinks(driver)).filter((l) => l.startsWith('task:t9>'))).to.deep.equal([]);
        } finally {
          CHAIN_LOCK_ROUNDS.max = rounds;
          pause.resume();
          pause.restore();
          await insert;
        }
      });

      it('statement counts per write by the depth of the chain (1, 3, 6)', async () => {
        const text = dialect === 'mysql' ? 'VARCHAR(64)' : 'TEXT';
        const counts: Record<number, { insert: number; move: number }> = {};
        for (const depth of [1, 3, 6]) {
          const levels: M[] = [];
          for (let i = 0; i <= depth; i++) {
            const type = `d${depth}l${i}`;
            levels.push((await db.define({ name: `L${depth}x${i}`, columns: i === 0 ? {} : { up_id: text }, decorate: (c, p) => { AccessResource(type)(c); if (i > 0) Parent(`d${depth}l${i - 1}`)(p, 'up_id'); } }, dialect)) as M);
          }
          for (let i = 0; i < depth; i++) await levels[i].insert(i === 0 ? [{ id: 'a0' }, { id: 'b0' }] : [{ id: `a${i}`, up_id: `a${i - 1}` }, { id: `b${i}`, up_id: `a${i - 1}` }]);
          const leaf = levels[depth];
          const spied = driver as unknown as { execute: (this: unknown, ...args: unknown[]) => Promise<unknown> };
          const original = spied.execute;
          const count = async (fn: () => PromiseLike<unknown>): Promise<number> => {
            let n = 0;
            spied.execute = function (this: unknown, ...args: unknown[]) {
              n++;
              return original.apply(this, args);
            };
            try {
              await fn();
            } finally {
              delete (spied as unknown as Record<string, unknown>).execute;
            }
            return n;
          };
          const insert = await count(() => leaf.insert({ id: 'z', up_id: `a${depth - 1}` }));
          const move = await count(() => leaf.update({ up_id: `b${depth - 1}` }).where('id', 'z'));
          counts[depth] = { insert, move };
        }
        report(`${dialect} statements by depth ${JSON.stringify(counts)}`);
        expect(counts).to.deep.equal(EXPECTED_COUNTS);
      });
    });
  }
});
