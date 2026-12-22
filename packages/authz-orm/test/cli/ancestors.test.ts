import * as chai from 'chai';
import 'mocha';

import { ChangeBus } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import type { AuthzChange } from '@spinajs/authz';
import { RecordingChangeBus, testHost } from '@spinajs/authz-testing';

import { DeleteQueryBuilder, QueryMiddleware, SelectQueryBuilder } from '@spinajs/orm';
import type { QueryBuilder } from '@spinajs/orm';

import { AUTHZ_RESOURCE_ANCESTOR_TABLE } from '../../src/ancestors/index.js';
import { AncestorsRebuildCommand } from '../../src/cli/commands/ancestors-rebuild.js';
import { AncestorsVerifyCommand } from '../../src/cli/commands/ancestors-verify.js';
import { AccessResource, Parent } from '../../src/index.js';
import { TestDb } from '../support/db.js';
import { ancestorLinks, createAncestorTable, dropAncestorTable, insertLinks } from '../support/ancestors.js';

const expect = chai.expect;

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  const log = console.log;
  const error = console.error;
  const exitCode = process.exitCode;
  process.exitCode = undefined;
  console.log = (...a: unknown[]) => void out.push(a.join(' '));
  console.error = (...a: unknown[]) => void err.push(a.join(' '));
  return {
    out,
    err,
    code: () => process.exitCode,
    restore: () => {
      console.log = log;
      console.error = error;
      process.exitCode = exitCode;
    },
  };
}

/** What row level security does to a role it shows no row: every select of the listed tables reads nothing. */
class HideTables extends QueryMiddleware {
  public order = 0;
  public hidden: string[] = [];
  public ancestorDeletes = 0;

  afterQueryCreation(): void {}

  beforeQueryExecution(query: QueryBuilder): void {
    const table = String(query.Table).toLowerCase();
    if (query instanceof DeleteQueryBuilder && table === AUTHZ_RESOURCE_ANCESTOR_TABLE) this.ancestorDeletes += 1;
    if (query instanceof SelectQueryBuilder && this.hidden.includes(table)) query.where(false);
  }
}

// At load, before the ORM boots: an instance registered with testHost.registerInRoot() after the boot was not run.
DI.register(HideTables).as(QueryMiddleware);

describe('authz:ancestors-verify / authz:ancestors-rebuild', function () {
  this.timeout(60000);
  let db: TestDb;
  let io: ReturnType<typeof capture>;
  let Project: Awaited<ReturnType<TestDb['define']>>;
  let Task: Awaited<ReturnType<TestDb['define']>>;

  before(async () => {
    db = await TestDb.open({ other: true });
  });

  after(async () => {
    await db?.close();
  });

  beforeEach(async () => {
    await createAncestorTable(db, 'sqlite');
    Project = await db.define({ name: 'Project', columns: { org_id: 'TEXT' }, rows: [{ id: 'p1', org_id: 'o1' }], decorate: (c, p) => { AccessResource('project')(c); Parent('org')(p, 'org_id'); } });
    Task = await db.define({ name: 'Task', columns: { project_id: 'TEXT' }, rows: [{ id: 't1', project_id: 'p1' }, { id: 't2', project_id: null }], decorate: (c, p) => { AccessResource('task')(c); Parent('project')(p, 'project_id'); } });
    io = capture();
  });

  afterEach(async () => {
    io.restore();
    await db.clear();
    await dropAncestorTable(db, 'sqlite');
  });

  const verify = (type?: string) => Object.assign(new AncestorsVerifyCommand(), { Orm: db.orm }).execute(type);
  const rebuild = (type?: string) => Object.assign(new AncestorsRebuildCommand(), { Orm: db.orm }).execute(type);

  it('verify reports missing, extra and wrong-depth rows with exit code 1', async () => {
    await insertLinks(db.driver(), ['task:t1>org:o1@3', 'task:t2>project:p9@1']);
    await verify('task');
    expect(io.out).to.include.members(['task: missing task:t1>project:p1@1', 'task: extra task:t2>project:p9@1']);
    expect(io.out.some((l) => l.startsWith('task: depth task:t1>org:o1 expected 2, found 3'))).to.equal(true);
    expect(io.out[io.out.length - 1]).to.equal('task: 1 missing, 1 extra, 1 wrong depth');
    expect(io.code()).to.equal(1);
  });

  it('rebuild keeps a parent of a partial type that has no row, and verify agrees', async () => {
    await db.define({ name: 'Placement', columns: { region_id: 'TEXT' }, rows: [{ id: 'acme', region_id: 'eu' }], decorate: (c, p) => { AccessResource('tenant', { partial: true })(c); Parent('region')(p, 'region_id'); } });
    await db.define({ name: 'Contract', columns: { tenant_id: 'TEXT' }, rows: [{ id: 'c1', tenant_id: 'acme' }, { id: 'c2', tenant_id: 'plain' }], decorate: (c, p) => { AccessResource('contract')(c); Parent('tenant')(p, 'tenant_id'); } });
    await rebuild('contract');
    expect(await ancestorLinks(db.driver())).to.deep.equal(['contract:c1>region:eu@2', 'contract:c1>tenant:acme@1', 'contract:c2>tenant:plain@1']);
    io.out.length = 0;
    await verify('contract');
    expect(io.out).to.deep.equal(['contract: ok']);
    expect(io.code()).to.equal(undefined);
  });

  it('rebuild rewrites every registered type; verify then passes with exit code 0', async () => {
    await insertLinks(db.driver(), ['task:t2>project:p9@1']);
    await rebuild();
    expect(await ancestorLinks(db.driver())).to.deep.equal(['project:p1>org:o1@1', 'task:t1>org:o1@2', 'task:t1>project:p1@1']);
    expect(io.out).to.include.members(['project: 1 rows', 'task: 2 rows']);
    io.out.length = 0;
    await verify();
    expect(io.out).to.deep.equal(['project: ok', 'task: ok']);
    expect(io.code()).to.equal(undefined);
  });

  it('verify without a type also reports rows of types no model declares', async () => {
    await rebuild();
    await insertLinks(db.driver(), ['ghost:g1>project:p1@1']);
    io.out.length = 0;
    await verify();
    expect(io.out).to.include('ghost: extra ghost:g1>project:p1@1');
    expect(io.code()).to.equal(1);
  });

  it('rebuild stops before it drops links to an ancestor type no @Parent names, unless --prune; verify names them', async () => {
    await rebuild();
    await insertLinks(db.driver(), ['task:t1>tenant:acme@1']);
    io.out.length = 0;
    await rebuild('task');
    expect(io.err.join('\n')).to.contain('task: rows link to tenant, which no @Parent of task names in this process');
    expect(io.err.join('\n')).to.not.match(/tenancy-orm/);
    expect(io.code()).to.equal(1);
    expect(await ancestorLinks(db.driver())).to.include('task:t1>tenant:acme@1');

    await verify('task');
    expect(io.out).to.include('task: extra task:t1>tenant:acme@1');
    expect(io.out.some((l) => l.startsWith('task: rows link to tenant, which no @Parent of task names in this process'))).to.equal(true);

    await Object.assign(new AncestorsRebuildCommand(), { Orm: db.orm }).execute('task', { prune: true });
    expect(await ancestorLinks(db.driver())).to.not.include('task:t1>tenant:acme@1');
  });

  it('rebuild --prune deletes the rows of a type the table lists and no model declares', async () => {
    await rebuild();
    await insertLinks(db.driver(), ['ghost:g1>project:p1@1']);
    await Object.assign(new AncestorsRebuildCommand(), { Orm: db.orm }).execute('ghost', { prune: true });
    expect((await ancestorLinks(db.driver())).filter((l) => l.startsWith('ghost:'))).to.deep.equal([]);
  });

  it('an unknown type is a usage error with exit code 1', async () => {
    await verify('nope');
    expect(io.err).to.deep.equal(["authz:ancestors: no @AccessResource model has type 'nope'"]);
    expect(io.code()).to.equal(1);
  });

  it('refuses a type whose connection is not the one authz_resource_ancestor is on', async () => {
    await db.useAuthz('other');
    try {
      await rebuild('task');
      expect(io.err).to.have.length(1);
      expect(io.err[0]).to.match(/^authz:ancestors: Task_\d+_\d+ \(resource 'task'\) runs on connection "sqlite", but authz_resource_ancestor is on connection "other" \(db\.Aliases\.authz\)$/);
      expect(io.code()).to.equal(1);
    } finally {
      await db.useAuthz('sqlite');
    }
  });

  it('refuses to run on two resource types on one table, and writes nothing', async () => {
    const Ticket = await db.define({ name: 'Ticket', columns: { project_id: 'TEXT' }, rows: [{ id: 'k1', project_id: 'p1' }], decorate: (c, p) => { AccessResource('ticket')(c); Parent('project')(p, 'project_id'); } });
    await db.define({ name: 'Item', columns: {}, table: db.table(Ticket), decorate: (c, p) => { AccessResource('item')(c); Parent('project')(p, 'project_id'); } });
    await rebuild();
    expect(io.err).to.have.length(1);
    expect(io.err[0]).to.contain(`map to one table '${db.table(Ticket)}'`);
    expect(io.code()).to.equal(1);
    expect(await ancestorLinks(db.driver())).to.deep.equal([]);
  });

  describe('the change a rebuild publishes', () => {
    let published: { change: AuthzChange; inTx: boolean }[];
    let undo: () => void;

    beforeEach(() => {
      const bus = new RecordingChangeBus();
      published = [];
      bus.subscribe((change) => published.push({ change, inTx: db.driver().Transactions.Current !== undefined }));
      undo = testHost.registerInRoot(ChangeBus, testHost.instance(bus));
    });

    afterEach(() => undo());

    const tagsPublished = () => published.map((p) => [...p.change.tags].sort());

    it('names each resource whose links the rebuild changed, after the commit', async () => {
      // t1: only a wrong depth; t2: a link to a parent it no longer has
      await insertLinks(db.driver(), ['task:t1>project:p1@1', 'task:t1>org:o1@3', 'task:t2>project:p9@1']);

      await rebuild('task');

      expect(io.err).to.deep.equal([]);
      expect(tagsPublished()).to.deep.equal([['scope:task:t1', 'scope:task:t2']]);
      expect(published[0].change.domain).to.equal('root');
      expect(published[0].inTx, 'published after the commit').to.equal(false);
    });

    it('names the resources a rebuild links for the first time', async () => {
      await rebuild('task');

      expect(tagsPublished()).to.deep.equal([['scope:task:t1']]);
    });

    it('publishes nothing when every row is already right', async () => {
      await rebuild();
      published.length = 0;

      await rebuild();

      expect(io.out.slice(-2)).to.deep.equal(['project: 1 rows', 'task: 2 rows']);
      expect(published).to.deep.equal([]);
    });

    it('cuts to * past 1000 resources of one type, not of the whole run', async () => {
      await insertLinks(db.driver(), Array.from({ length: 1001 }, (_, i) => `task:x${i}>project:p9@1`));

      await rebuild();

      expect(tagsPublished()).to.deep.equal([['scope:project:p1'], ['*']]);
    });

    it('names the resources --prune deletes the rows of', async () => {
      await insertLinks(db.driver(), ['ghost:g1>project:p1@1']);

      await Object.assign(new AncestorsRebuildCommand(), { Orm: db.orm }).execute('ghost', { prune: true });

      expect(tagsPublished()).to.deep.equal([['scope:ghost:g1']]);
    });
  });

  describe('a read that sees no row', () => {
    let hide: HideTables;
    let published: AuthzChange[];
    let undoBus: () => void;

    beforeEach(() => {
      const found = DI.resolve(Array.ofType(QueryMiddleware)).find((m): m is HideTables => m instanceof HideTables);
      if (found === undefined) throw new Error('HideTables is not among the query middlewares');
      hide = found;
      const bus = new RecordingChangeBus();
      published = [];
      bus.subscribe((change) => published.push(change));
      undoBus = testHost.registerInRoot(ChangeBus, testHost.instance(bus));
    });

    afterEach(() => {
      undoBus();
      hide.hidden = [];
    });

    it('stops before it deletes the links of a type, publishes nothing and exits with code 1', async () => {
      await rebuild();
      const before = await ancestorLinks(db.driver());
      published.length = 0;
      io.out.length = 0;
      hide.hidden = [db.table(Task).toLowerCase(), db.table(Project).toLowerCase()];
      hide.ancestorDeletes = 0;

      await rebuild();

      expect(io.code()).to.equal(1);
      expect(io.err).to.deep.equal([
        'project: the rebuild computed no links from the @Parent columns, but authz_resource_ancestor holds 1 row of this type; nothing of project was changed. A read that sees no row computes nothing (row level security as a role it hides the rows from, a connection to another database). If the type has no links any more, run the rebuild again with --allow-empty',
      ]);
      expect(io.out).to.deep.equal([]);
      expect(hide.ancestorDeletes).to.equal(0);
      expect(await ancestorLinks(db.driver())).to.deep.equal(before);
      expect(published).to.deep.equal([]);
    });

    it('deletes them with --allow-empty and publishes the resources it unlinked', async () => {
      await rebuild();
      published.length = 0;
      hide.hidden = [db.table(Task).toLowerCase()];

      await Object.assign(new AncestorsRebuildCommand(), { Orm: db.orm }).execute('task', { allowEmpty: true });

      expect(io.code()).to.equal(undefined);
      expect((await ancestorLinks(db.driver())).filter((l) => l.startsWith('task:'))).to.deep.equal([]);
      expect(published.map((c) => [...c.tags].sort())).to.deep.equal([['scope:task:t1']]);
    });

    it('rebuilds a type that has no stored and no computed link without the flag', async () => {
      hide.hidden = [db.table(Task).toLowerCase()];

      await rebuild('task');

      expect(io.code()).to.equal(undefined);
      expect(io.out).to.include('task: 0 rows');
    });
  });
});
