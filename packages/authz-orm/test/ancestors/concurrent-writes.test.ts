import * as chai from 'chai';
import 'mocha';
import sinon from 'sinon';

import { InsertQueryBuilder } from '@spinajs/orm';
import type { ModelBase, OrmDriver } from '@spinajs/orm';

import { AncestorsRebuildCommand } from '../../src/cli/commands/ancestors-rebuild.js';
import { AncestorsVerifyCommand } from '../../src/cli/commands/ancestors-verify.js';
import { AUTHZ_RESOURCE_ANCESTOR_TABLE, AUTHZ_RESOURCE_LOCK_TABLE } from '../../src/ancestors/index.js';
import { AccessResource, Parent } from '../../src/index.js';
import { TestDb } from '../support/db.js';
import type { Dialect } from '../support/db.js';
import { ancestorLinks, createAncestorTable, dropAncestorTable } from '../support/ancestors.js';

const expect = chai.expect;

type M = typeof ModelBase & { insert(v: object | object[]): Promise<unknown>; update(v: object): { where(...a: unknown[]): Promise<unknown> }; destroy(pk: unknown): Promise<unknown> };

function gate(): { wait: Promise<void>; open: () => void } {
  let open = (): void => undefined;
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
}

/** Resolves with the error, or undefined: a promise the test awaits later must not reject unhandled. */
const settled = (p: PromiseLike<unknown>): Promise<unknown> => Promise.resolve(p).then(
  () => undefined,
  (e: unknown) => e,
);

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const LINKS_OF = (links: readonly string[], ...refs: string[]) => links.filter((l) => refs.some((r) => l.startsWith(`${r}>`)));

/** Sessions of the test's own database that wait on a lock (see rebuild-concurrent.test.ts). */
const LOCK_WAITERS = new Map<Dialect, string>([
  ['postgres', `SELECT COUNT(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`],
  ['mysql', `SELECT COUNT(DISTINCT t.PROCESSLIST_ID) AS n FROM performance_schema.data_lock_waits w JOIN performance_schema.threads t ON t.THREAD_ID = w.REQUESTING_THREAD_ID WHERE t.PROCESSLIST_DB = DATABASE()`],
]);

const report = (line: string): void => void process.stdout.write(`      measured ${line}\n`);

// Two connections: transaction A writes and is held open; B writes meanwhile; A commits once B waits on a lock or ended.
// SQLite has one writer, so B would only queue behind A: these scenarios cannot interleave there.
describe('concurrent writes of one subtree', function () {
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
      let Project: M;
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
        Project = (await db.define({ name: 'Project', columns: { org_id: text, title: text }, decorate: (c, p) => { AccessResource('project')(c); Parent('org')(p, 'org_id'); } }, dialect)) as M;
        Task = (await db.define({ name: 'Task', columns: { project_id: text, title: text }, decorate: (c, p) => { AccessResource('task')(c); Parent('project')(p, 'project_id'); } }, dialect)) as M;
        await Project.insert([{ id: 'p1', org_id: 'o1' }, { id: 'p2', org_id: 'o2' }]);
        await Task.insert([{ id: 't1', project_id: 'p1' }, { id: 't2', project_id: 'p1' }]);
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

      async function waiters(): Promise<number> {
        return Number(((await db.raw(LOCK_WAITERS.get(dialect) ?? 'SELECT 0 AS n', [], dialect)) as { n: unknown }[])[0].n);
      }

      /** Until a session of this database waits on a lock, or `end` settles; bounded, so a stuck step fails with a message. */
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

      /** A transaction on a connection of its own: `first`, then wait for `go()`, then `second`. Released in the test's `finally`. */
      function stepped(first: () => PromiseLike<unknown>, second: () => PromiseLike<unknown> = () => Promise.resolve()) {
        const reached = gate();
        const go = gate();
        let finished = false;
        const done = settled(
          driver.transaction(async () => {
            try {
              await first();
            } finally {
              reached.open();
            }
            await go.wait;
            await second();
          }),
        ).then((e) => {
          finished = true;
          return e;
        });
        return { reached: reached.wait, go: go.open, done, finished: () => finished };
      }

      /** A holds `first` open; `second` runs meanwhile; A commits once `second` waits or ended. Returns both results and B's time. */
      async function interleave(first: () => PromiseLike<unknown>, second: () => PromiseLike<unknown>) {
        const a = stepped(first);
        try {
          await a.reached;
          const started = Date.now();
          const b = settled(second()).then((e) => ({ e, ms: Date.now() - started }));
          const how = await untilWaitingOrDone(b, 'the second write');
          a.go();
          const [ae, be] = await Promise.all([a.done, b]);
          return { a: ae, b: be.e, waited: how === 'waited', ms: be.ms };
        } finally {
          a.go();
          await a.done;
        }
      }

      /** Holds the next INSERT into authz_resource_ancestor until `resume()`: a write paused between its reads and its rows. */
      function pauseAncestorInsert(): { reached: Promise<void>; resume: () => void; restore: () => void } {
        const reached = gate();
        const resume = gate();
        let armed = true;
        const execute = driver.execute.bind(driver);
        const stub = sinon.stub(driver, 'execute').callsFake((...args: Parameters<OrmDriver['execute']>) => {
          const [query] = args;
          if (armed && query instanceof InsertQueryBuilder && Reflect.get(query, '_table') === AUTHZ_RESOURCE_ANCESTOR_TABLE) {
            armed = false;
            reached.open();
            return resume.wait.then(() => execute(...args));
          }
          return execute(...args);
        });
        return { reached: reached.wait, resume: resume.open, restore: () => stub.restore() };
      }

      /** Runs `write` until it is paused before its ancestor rows, then `other`; resumes `write` once `other` waits or ended. */
      async function pausedThen(write: () => PromiseLike<unknown>, other: () => PromiseLike<unknown>): Promise<{ write: unknown; other: unknown; waited: boolean }> {
        const pause = pauseAncestorInsert();
        const first = settled(write());
        let second: Promise<unknown> = Promise.resolve('not started');
        try {
          await Promise.race([
            pause.reached,
            first.then(() => {
              throw new Error('the write ended without writing ancestor rows');
            }),
          ]);
          second = settled(other());
          const how = await untilWaitingOrDone(second, 'the second write');
          pause.resume();
          return { write: await first, other: await second, waited: how === 'waited' };
        } finally {
          pause.resume();
          pause.restore();
          await Promise.all([first, second]);
        }
      }

      const expectBoth = (r: { a: unknown; b: unknown }): void => {
        expect(r.a === undefined ? 'ok' : message(r.a), 'the held write').to.equal('ok');
        expect(r.b === undefined ? 'ok' : message(r.b), 'the second write').to.equal('ok');
      };

      it("1. a row inserted under a parent another transaction moves gets the parent's new ancestors", async () => {
        const r = await interleave(() => Project.update({ org_id: 'o3' }).where('id', 'p1'), () => Task.insert({ id: 't3', project_id: 'p1' }));
        report(`${dialect} case 1: waited ${r.waited}, ${r.ms} ms`);
        expectBoth(r);
        expect(LINKS_OF(await ancestorLinks(driver), 'task:t3')).to.deep.equal(['task:t3>org:o3@2', 'task:t3>project:p1@1']);
        expect(await drift()).to.deep.equal([]);
      });

      it("2. a move of a row while its parent moves leaves only the row's new parent", async () => {
        const r = await interleave(() => Project.update({ org_id: 'o3' }).where('id', 'p1'), () => Task.update({ project_id: 'p2' }).where('id', 't1'));
        report(`${dialect} case 2: waited ${r.waited}, ${r.ms} ms`);
        expectBoth(r);
        expect(LINKS_OF(await ancestorLinks(driver), 'task:t1')).to.deep.equal(['task:t1>org:o2@2', 'task:t1>project:p2@1']);
        expect(await drift()).to.deep.equal([]);
      });

      it("2b. a move of a row while its parent moves to the row's new org does not collide", async () => {
        const r = await interleave(() => Project.update({ org_id: 'o2' }).where('id', 'p1'), () => Task.update({ project_id: 'p2' }).where('id', 't1'));
        report(`${dialect} case 2b: waited ${r.waited}, ${r.ms} ms`);
        expectBoth(r);
        expect(LINKS_OF(await ancestorLinks(driver), 'task:t1')).to.deep.equal(['task:t1>org:o2@2', 'task:t1>project:p2@1']);
        expect(await drift()).to.deep.equal([]);
      });

      it('3. a row inserted under a parent another transaction deletes inherits nothing of it', async () => {
        const r = await interleave(() => Project.destroy('p1'), () => Task.insert({ id: 't3', project_id: 'p1' }));
        report(`${dialect} case 3: waited ${r.waited}, ${r.ms} ms`);
        expectBoth(r);
        expect(LINKS_OF(await ancestorLinks(driver), 'task:t1', 'task:t2', 'task:t3')).to.deep.equal([]);
        expect(await drift()).to.deep.equal([]);
      });

      // On MySQL a plain read before the lock waits would fix the snapshot, and p9 would look like a parent without a row.
      it('3b. a deleted place of a partial type keeps the parent a child got while the delete waited', async () => {
        const text = dialect === 'mysql' ? 'VARCHAR(64)' : 'TEXT';
        const Placement = (await db.define({ name: 'Placement', columns: { region_id: text }, decorate: (c, p) => { AccessResource('tenant', { partial: true })(c); Parent('region')(p, 'region_id'); } }, dialect)) as M;
        const Contract = (await db.define({ name: 'Contract', columns: { tenant_id: text, project_id: text }, decorate: (c, p) => { AccessResource('contract')(c); Parent('tenant')(p, 'tenant_id'); Parent('project')(p, 'project_id'); } }, dialect)) as M;
        await Placement.insert({ id: 'acme', region_id: 'eu' });
        await Contract.insert({ id: 'c1', tenant_id: 'acme', project_id: 'p1' });
        const r = await interleave(
          async () => {
            await Project.insert({ id: 'p9', org_id: 'o9' });
            await Contract.update({ project_id: 'p9' }).where('id', 'c1');
          },
          () => Placement.destroy('acme'),
        );
        report(`${dialect} case 3b: waited ${r.waited}, ${r.ms} ms`);
        expectBoth(r);
        expect(LINKS_OF(await ancestorLinks(driver), 'contract:c1')).to.deep.equal(['contract:c1>org:o9@2', 'contract:c1>project:p9@1', 'contract:c1>tenant:acme@1']);
        expect(await drift()).to.deep.equal([]);
      });

      it('4a. moves of two sibling rows (wait measured)', async () => {
        const r = await interleave(() => Task.update({ project_id: 'p2' }).where('id', 't1'), () => Task.update({ project_id: 'p2' }).where('id', 't2'));
        report(`${dialect} case 4a siblings: waited ${r.waited}, ${r.ms} ms`);
        expectBoth(r);
        if (dialect === 'postgres') expect(r.waited, 'a sibling move waits on PostgreSQL').to.equal(false);
        expect(LINKS_OF(await ancestorLinks(driver), 'task:t1', 'task:t2')).to.deep.equal(['task:t1>org:o2@2', 'task:t1>project:p2@1', 'task:t2>org:o2@2', 'task:t2>project:p2@1']);
        expect(await drift()).to.deep.equal([]);
      });

      it('4b. two moves of one row end at the later one', async () => {
        const r = await interleave(() => Task.update({ project_id: 'p2' }).where('id', 't1'), () => Task.update({ project_id: 'p1' }).where('id', 't1'));
        report(`${dialect} case 4b same row: waited ${r.waited}, ${r.ms} ms`);
        expectBoth(r);
        expect(LINKS_OF(await ancestorLinks(driver), 'task:t1')).to.deep.equal(['task:t1>org:o1@2', 'task:t1>project:p1@1']);
        expect(await drift()).to.deep.equal([]);
      });

      for (const [name, prepare] of [
        ['race, parent first', async () => undefined],
        ['race, parent first, its lock row left by an earlier life of the id', async () => void (await driver.insert().into(AUTHZ_RESOURCE_LOCK_TABLE).values([{ resource_type: 'project', resource_id: 'p9' }]))],
      ] as const) {
        it(`${name}: a child inserted while another transaction inserts its parent is linked`, async () => {
          await prepare();
          const r = await interleave(() => Project.insert({ id: 'p9', org_id: 'o1' }), () => Task.insert({ id: 'x1', project_id: 'p9' }));
          const links = LINKS_OF(await ancestorLinks(driver), 'task:x1');
          report(`${dialect} ${name}: waited ${r.waited}, ${r.ms} ms, links ${JSON.stringify(links)}, verify ${JSON.stringify(await drift())}`);
          expectBoth(r);
          expect(links).to.deep.equal(['task:x1>org:o1@2', 'task:x1>project:p9@1']);
        });
      }

      it('race, child first: a parent inserted while another transaction inserts its child links the child', async () => {
        const r = await interleave(() => Task.insert({ id: 'x2', project_id: 'p8' }), () => Project.insert({ id: 'p8', org_id: 'o1' }));
        const links = LINKS_OF(await ancestorLinks(driver), 'task:x2');
        report(`${dialect} race, child first: waited ${r.waited}, ${r.ms} ms, links ${JSON.stringify(links)}, verify ${JSON.stringify(await drift())}`);
        expectBoth(r);
        expect(links).to.deep.equal(['task:x2>org:o1@2', 'task:x2>project:p8@1']);
      });

      /** Two stepped transactions: both run `first`, then both `second`; returns each one's result. */
      async function bothStepped(t1: ReturnType<typeof stepped>, t2: ReturnType<typeof stepped>, what: string) {
        const started = Date.now();
        try {
          await t1.reached;
          let second = false;
          void t2.reached.then(() => (second = true));
          const deadline = Date.now() + 30000;
          while (!second && (await waiters()) === 0) {
            if (Date.now() > deadline) throw new Error(`${what}: the second transaction neither reaches its gate nor waits after 30 s`);
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          t1.go();
          const deadline2 = Date.now() + 5000;
          while (!t1.finished() && (await waiters()) === 0 && Date.now() < deadline2) await new Promise((resolve) => setTimeout(resolve, 20));
          t2.go();
          const [e1, e2] = await Promise.all([t1.done, t2.done]);
          return { t1: e1 === undefined ? 'ok' : message(e1), t2: e2 === undefined ? 'ok' : message(e2), secondReachedGate: second, ms: Date.now() - started };
        } finally {
          t1.go();
          t2.go();
          await Promise.all([t1.done, t2.done]);
        }
      }

      it('an insert that no other observer puts in a transaction still holds its locks: a move started while it runs waits for it', async () => {
        const Plain = (await db.define({ name: 'Plain', columns: { project_id: dialect === 'mysql' ? 'VARCHAR(64)' : 'TEXT' }, decorate: (c, p) => { AccessResource('plain', { changelog: false })(c); Parent('project')(p, 'project_id'); } }, dialect)) as M;
        const r = await pausedThen(() => Plain.insert({ id: 'x3', project_id: 'p1' }), () => Project.update({ org_id: 'o5' }).where('id', 'p1'));
        report(`${dialect} F1 changelog false: move waited ${r.waited}`);
        expectBoth({ a: r.write, b: r.other });
        expect(r.waited, 'the move waits for the insert').to.equal(true);
        const links = LINKS_OF(await ancestorLinks(driver), 'plain:x3');
        const verify = await drift();
        expect(links).to.deep.equal(['plain:x3>org:o5@2', 'plain:x3>project:p1@1']);
        expect(verify).to.deep.equal([]);
      });

      it('a root-type insert that links an existing child holds its locks: a move of the child started meanwhile waits for it', async () => {
        const Org = (await db.define({ name: 'Org', columns: {}, decorate: (c) => AccessResource('org')(c) }, dialect)) as M;
        await Org.insert([{ id: 'o1' }, { id: 'o2' }]);
        await Project.insert({ id: 'p9', org_id: 'o9' });
        const r = await pausedThen(() => Org.insert({ id: 'o9' }), () => Project.update({ org_id: 'o2' }).where('id', 'p9'));
        report(`${dialect} F1 root type: move waited ${r.waited}`);
        expectBoth({ a: r.write, b: r.other });
        expect(r.waited, 'the move waits for the insert').to.equal(true);
        expect(LINKS_OF(await ancestorLinks(driver), 'project:p9')).to.deep.equal(['project:p9>org:o2@1']);
        expect(await drift()).to.deep.equal([]);
      });

      // The share-locked reads of the descendants and of their direct parents are what make the move find t3, and t3's
      // parent, after the wait on MySQL, whose plain reads would see the snapshot from before it.
      it('a move of a parent while a row inserted under it is still open links the row to the new ancestors', async () => {
        const r = await interleave(() => Task.insert({ id: 't3', project_id: 'p1' }), () => Project.update({ org_id: 'o5' }).where('id', 'p1'));
        const links = LINKS_OF(await ancestorLinks(driver), 'task:t3');
        const verify = await drift();
        report(`${dialect} F2 reversed case 1: waited ${r.waited}, ${r.ms} ms, links ${JSON.stringify(links)}, verify ${JSON.stringify(verify)}`);
        expectBoth(r);
        expect(links).to.deep.equal(['task:t3>org:o5@2', 'task:t3>project:p1@1']);
        expect(verify).to.deep.equal([]);
      });

      // The move must open its MySQL snapshot after its lock waits, or its check that o5 exists reads from before o5 did.
      it('a move of a row under a parent another transaction is still inserting links it and its children to that parent', async () => {
        const Org = (await db.define({ name: 'Org', columns: {}, decorate: (c) => AccessResource('org')(c) }, dialect)) as M;
        await Org.insert([{ id: 'o1' }, { id: 'o2' }]);
        const r = await interleave(() => Org.insert({ id: 'o5' }), () => Project.update({ org_id: 'o5' }).where('id', 'p1'));
        const links = LINKS_OF(await ancestorLinks(driver), 'project:p1', 'task:t1');
        const verify = await drift();
        report(`${dialect} move under a parent being inserted: waited ${r.waited}, ${r.ms} ms, links ${JSON.stringify(links)}, verify ${JSON.stringify(verify)}`);
        expectBoth(r);
        expect(r.waited, 'the move waits for the insert').to.equal(true);
        expect(links).to.deep.equal(['project:p1>org:o5@1', 'task:t1>org:o5@2', 'task:t1>project:p1@1']);
        expect(verify).to.deep.equal([]);
      });

      it('D1: two transactions each insert a child under p1, then update p1: both commit', async () => {
        const r = await bothStepped(
          stepped(() => Task.insert({ id: 't5', project_id: 'p1' }), () => Project.update({ title: 'a' }).where('id', 'p1')),
          stepped(() => Task.insert({ id: 't6', project_id: 'p1' }), () => Project.update({ title: 'b' }).where('id', 'p1')),
          'D1',
        );
        report(`${dialect} D1: ${JSON.stringify(r)}`);
        if (dialect === 'mysql' && [r.t1, r.t2].some((x) => x !== 'ok')) {
          const status = (await db.raw('SHOW ENGINE INNODB STATUS', [], dialect)) as { Status: string }[];
          const text = status[0]?.Status ?? '';
          const from = text.indexOf('LATEST DETECTED DEADLOCK');
          report(`${dialect} D1 deadlock: ${text.slice(from, text.indexOf('TRANSACTIONS', from + 30))}`);
        }
        expect([r.t1, r.t2]).to.deep.equal(['ok', 'ok']);
        expect(LINKS_OF(await ancestorLinks(driver), 'task:t5', 'task:t6')).to.deep.equal(['task:t5>org:o1@2', 'task:t5>project:p1@1', 'task:t6>org:o1@2', 'task:t6>project:p1@1']);
        expect(await drift()).to.deep.equal([]);
      });

      it('D2: a transaction updates t1 then p1 while another moves p1: both commit', async () => {
        const app = stepped(() => Task.update({ title: 'x' }).where('id', 't1'), () => Project.update({ title: 'y' }).where('id', 'p1'));
        let move: Promise<unknown> = Promise.resolve(undefined);
        const started = Date.now();
        try {
          await app.reached;
          move = settled(Project.update({ org_id: 'o3' }).where('id', 'p1'));
          const how = await untilWaitingOrDone(move, 'D2 move');
          app.go();
          const [ea, em] = await Promise.all([app.done, move]);
          report(`${dialect} D2: move ${how} for the application; app ${ea === undefined ? 'ok' : message(ea)}, move ${em === undefined ? 'ok' : message(em)}, ${Date.now() - started} ms`);
          expect([ea === undefined ? 'ok' : message(ea), em === undefined ? 'ok' : message(em)]).to.deep.equal(['ok', 'ok']);
        } finally {
          app.go();
          await Promise.all([app.done, move]);
        }
        expect(LINKS_OF(await ancestorLinks(driver), 'task:t1', 'project:p1')).to.deep.equal(['project:p1>org:o3@1', 'task:t1>org:o3@2', 'task:t1>project:p1@1']);
        expect(await drift()).to.deep.equal([]);
      });

      it('D3: inserts under p1 then p2, and under p2 then p1: both commit', async () => {
        const r = await bothStepped(
          stepped(() => Task.insert({ id: 't5', project_id: 'p1' }), () => Task.insert({ id: 't6', project_id: 'p2' })),
          stepped(() => Task.insert({ id: 't7', project_id: 'p2' }), () => Task.insert({ id: 't8', project_id: 'p1' })),
          'D3',
        );
        report(`${dialect} D3: ${JSON.stringify(r)}`);
        expect([r.t1, r.t2]).to.deep.equal(['ok', 'ok']);
        expect(await drift()).to.deep.equal([]);
      });

      describe('an inserter in an explicit transaction that read before (MySQL REPEATABLE READ)', () => {
        before(function () {
          if (dialect !== 'mysql') this.skip();
        });

        const readFirst = (write: () => PromiseLike<unknown>) => () =>
          driver.transaction(async () => {
            const iso = (await db.raw('SELECT @@transaction_isolation AS i', [], dialect)) as { i: string }[];
            report(`${dialect} inserter isolation ${iso[0]?.i}`);
            await driver.select().from(db.table(Project)).where('id', 'p2');
            await write();
          });

        it('RR-1: insert under a parent another transaction moves', async () => {
          const r = await interleave(() => Project.update({ org_id: 'o3' }).where('id', 'p1'), readFirst(() => Task.insert({ id: 't3', project_id: 'p1' })));
          const links = LINKS_OF(await ancestorLinks(driver), 'task:t3');
          report(`${dialect} RR-1: waited ${r.waited}, links ${JSON.stringify(links)}, verify ${JSON.stringify(await drift())}`);
          expectBoth(r);
          expect(links).to.deep.equal(['task:t3>org:o3@2', 'task:t3>project:p1@1']);
        });

        // As RR-3: the snapshot predates the parent's commit, so the child stays unlinked, a denial verify reports (known limit).
        it('RR-race: a child inserted while another transaction inserts its parent stays unlinked', async () => {
          const r = await interleave(() => Project.insert({ id: 'p9', org_id: 'o1' }), readFirst(() => Task.insert({ id: 'x1', project_id: 'p9' })));
          const links = LINKS_OF(await ancestorLinks(driver), 'task:x1');
          const verify = await drift();
          report(`${dialect} RR-race: waited ${r.waited}, links ${JSON.stringify(links)}, verify ${JSON.stringify(verify)}`);
          expectBoth(r);
          expect(links).to.deep.equal([]);
          expect(verify).to.deep.equal(['task: missing task:x1>org:o1@2', 'task: missing task:x1>project:p9@1', 'task: 2 missing, 0 extra, 0 wrong depth']);
        });

        // As RR-race, for a move: the snapshot predates the new parent, so the moved row and the rows below it lose every link above it (known limit).
        it('RR-move: a move under a parent another transaction is inserting leaves the moved rows without links above it', async () => {
          const Org = (await db.define({ name: 'Org', columns: {}, decorate: (c) => AccessResource('org')(c) }, dialect)) as M;
          await Org.insert([{ id: 'o1' }, { id: 'o2' }]);
          const r = await interleave(() => Org.insert({ id: 'o5' }), readFirst(() => Project.update({ org_id: 'o5' }).where('id', 'p1')));
          const links = LINKS_OF(await ancestorLinks(driver), 'project:p1', 'task:t1');
          const verify = await drift();
          report(`${dialect} RR-move: waited ${r.waited}, links ${JSON.stringify(links)}, verify ${JSON.stringify(verify)}`);
          expectBoth(r);
          expect(links).to.deep.equal(['task:t1>project:p1@1']);
          expect(verify).to.deep.equal(['project: missing project:p1>org:o5@1', 'project: 1 missing, 0 extra, 0 wrong depth', 'task: missing task:t1>org:o5@2', 'task: missing task:t2>org:o5@2', 'task: 2 missing, 0 extra, 0 wrong depth']);
        });

        // The transaction's snapshot predates the delete it waited for: a link to the deleted id only, which grants nothing (known limit).
        it('RR-3: insert under a parent another transaction deletes keeps a link to its id only', async () => {
          const r = await interleave(() => Project.destroy('p1'), readFirst(() => Task.insert({ id: 't3', project_id: 'p1' })));
          const links = LINKS_OF(await ancestorLinks(driver), 'task:t3');
          const verify = await drift();
          report(`${dialect} RR-3: waited ${r.waited}, links ${JSON.stringify(links)}, verify ${JSON.stringify(verify)}`);
          expectBoth(r);
          expect(links).to.deep.equal(['task:t3>project:p1@1']);
          expect(verify).to.deep.equal(['task: extra task:t3>project:p1@1', 'task: 0 missing, 1 extra, 0 wrong depth']);
        });
      });

      it('statement counts per write (uncontended)', async () => {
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
        const counts = {
          insertUnderParent: await count(() => Task.insert({ id: 't3', project_id: 'p1' })),
          moveLeaf: await count(() => Task.update({ project_id: 'p2' }).where('id', 't3')),
          moveParentWithChildren: await count(() => Project.update({ org_id: 'o3' }).where('id', 'p1')),
          deleteParentWithChildren: await count(() => Project.destroy('p1')),
          writeWithoutParentWork: await count(() => Task.update({ title: 'z' }).where('id', 't3')),
        };
        expect(counts).to.deep.equal({ insertUnderParent: 15, moveLeaf: 21, moveParentWithChildren: 24, deleteParentWithChildren: 13, writeWithoutParentWork: 1 });
      });

      it('a write fails, and changes nothing, when authz_resource_lock is missing', async () => {
        await db.raw(`DROP TABLE ${TestDb.quote(AUTHZ_RESOURCE_LOCK_TABLE, dialect)}`, [], dialect);
        const failed = await settled(Task.insert({ id: 't3', project_id: 'p1' }));
        expect(failed).to.be.instanceOf(Error);
        expect(message(failed)).to.contain(AUTHZ_RESOURCE_LOCK_TABLE);
        expect(LINKS_OF(await ancestorLinks(driver), 'task:t3')).to.deep.equal([]);
      });

      it('authz:ancestors-rebuild prunes the lock rows no write can wait on, and keeps the others', async () => {
        await Task.insert({ id: 't9', project_id: 'p9' });
        await driver.insert().into(AUTHZ_RESOURCE_LOCK_TABLE).values([{ resource_type: 'project', resource_id: 'gone' }]);
        const locks = async (): Promise<string[]> => ((await driver.select().from(AUTHZ_RESOURCE_LOCK_TABLE).columns(['resource_type', 'resource_id'])) as { resource_type: string; resource_id: string }[]).map((r) => `${r.resource_type}:${r.resource_id}`).sort();
        expect(await locks()).to.include.members(['project:gone', 'project:p1', 'project:p9', 'task:t9']);
        await Object.assign(new AncestorsRebuildCommand(), { Orm: db.orm }).execute('project');
        const after = await locks();
        expect(after, 'p9 has no row, but t9 names it').to.include.members(['project:p1', 'project:p9', 'task:t9']);
        expect(after).to.not.include('project:gone');
      });
    });
  }
});
