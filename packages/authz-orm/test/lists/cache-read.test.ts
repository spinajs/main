import * as chai from 'chai';
import 'mocha';
import sinon from 'sinon';

import { AuthzCacheTags, authzStorage, runWithPrincipal } from '@spinajs/authz';
import type { AccessPlan, AuthzService, Principal } from '@spinajs/authz';
import { testHost } from '@spinajs/authz-testing';
import { DI } from '@spinajs/di';
import { Log } from '@spinajs/log-common';
import { SelectQueryBuilder } from '@spinajs/orm';
import type { IWhereBuilder, ModelBase, PrincipalRead } from '@spinajs/orm';

import { AccessResource, PlanTermCompiler } from '../../src/index.js';
import { createAncestorTable, dropAncestorTable } from '../support/ancestors.js';
import { TestDb } from '../support/db.js';
import { FlagTerm } from '../support/flag-term.js';

const expect = chai.expect;

const alice: Principal = { type: 'user', id: 'alice', authenticated: true, source: 'test', attributes: {} };
const bob: Principal = { type: 'user', id: 'bob', authenticated: true, source: 'test', attributes: {} };

function flagOf(args: unknown): string {
  const flag = typeof args === 'object' && args !== null && 'flag' in args ? args.flag : undefined;
  if (typeof flag !== 'string') throw new Error('test.tagged args must be { flag }');
  return flag;
}

/** The row's flag column equals args.flag, and the term names one tag per flag. */
class TaggedTerm extends PlanTermCompiler {
  readonly op = 'test.tagged';

  apply(args: unknown, where: IWhereBuilder<unknown>): void {
    where.where('flag', flagOf(args));
  }

  cacheTags(args: unknown): readonly string[] {
    return [`flag:${flagOf(args)}`];
  }
}

/** Renders a tag under its domain, like a cache outside authz would; answers undefined while switched off. */
class EchoTags extends AuthzCacheTags {
  on = true;

  render(domain: string, tags: readonly string[]): readonly string[] | undefined {
    return this.on ? [...new Set(tags.map((tag) => `${domain}|${tag}`))].sort() : undefined;
  }
}

const keptPlan = (who: Principal, op = 'test.tagged'): AccessPlan => ({ kind: 'filter', permit: [{ op, args: { flag: 'green' } }], deny: [], cache: { key: `key-${who.id}`, tags: ['*', `subject:user:${who.id}`], ttlMs: 30_000 } });

function sel<Q extends object>(query: Q): Q & SelectQueryBuilder {
  if (!(query instanceof SelectQueryBuilder)) throw new Error('not a select builder');
  return query;
}

const readOf = (query: SelectQueryBuilder): PrincipalRead | undefined => query.Context.principalReads?.authz;

describe('.accessible() describes what its filter read', function () {
  this.timeout(60000);
  let db: TestDb;
  let service: AuthzService;
  let tags: EchoTags;
  let dropTags: () => void;
  let planFor: (who: Principal) => AccessPlan;
  let Task: typeof ModelBase & (new () => ModelBase);
  let Project: typeof ModelBase & (new () => ModelBase);
  const undo: (() => void)[] = [];

  before(async () => {
    db = await TestDb.open({ postgres: false });
  });

  after(async () => {
    await db?.close();
  });

  beforeEach(async () => {
    tags = new EchoTags();
    planFor = (who) => keptPlan(who);
    undo.push(testHost.registerInRoot(PlanTermCompiler, FlagTerm), testHost.registerInRoot(PlanTermCompiler, TaggedTerm));
    dropTags = testHost.registerInRoot(AuthzCacheTags, testHost.instance(tags));
    service = await (await testHost.domains()).service('root');
    sinon.stub(service, 'accessPlan').callsFake((who: Principal) => Promise.resolve(planFor(who)));
    await createAncestorTable(db, 'sqlite');
    Task = await db.define(
      {
        name: 'Task',
        columns: { flag: 'TEXT', project_id: 'TEXT' },
        rows: [
          { id: 't1', flag: 'green', project_id: 'p1' },
          { id: 't2', flag: 'red', project_id: 'p2' },
        ],
        decorate: (c) => AccessResource('task')(c),
      },
      'sqlite',
    );
    Project = await db.define(
      {
        name: 'Project',
        columns: { title: 'TEXT' },
        rows: [
          { id: 'p1', title: 'a' },
          { id: 'p2', title: 'b' },
        ],
      },
      'sqlite',
    );
  });

  afterEach(async () => {
    sinon.restore();
    dropTags();
    for (const fn of undo.splice(0).reverse()) fn();
    await testHost.resetRoot();
    await db.clear();
    await dropAncestorTable(db, 'sqlite');
  });

  const as = <T>(who: Principal, fn: () => PromiseLike<T>): Promise<T> => runWithPrincipal(who, async () => fn());

  it('names the plan key, the rendered tags of the plan and its terms, the ttl and the statements the filter added', async () => {
    const query = sel(Task.query().accessible('task:read'));
    const rows: ModelBase[] = await as(alice, () => query);
    const read = readOf(query);

    expect(rows).to.have.length(1);
    if (read?.kind !== 'read') throw new Error(`not described: ${JSON.stringify(read)}`);
    expect([read.key, read.tags, read.ttlMs, read.statements.length]).to.deep.equal(['key-alice', ['root|*', 'root|flag:green', 'root|subject:user:alice'], 30_000, 1]);
    expect(query.Statements).to.include(read.statements[0]);
  });

  it('keys every principal apart', async () => {
    const forAlice = sel(Task.query().accessible('task:read'));
    const forBob = sel(Task.query().accessible('task:read'));
    await as(alice, () => forAlice);
    await as(bob, () => forBob);

    expect([readOf(forAlice), readOf(forBob)].map((read) => (read?.kind === 'read' ? read.key : read?.kind))).to.deep.equal(['key-alice', 'key-bob']);
  });

  it('refuses a plan with a term that has no cacheTags, naming the term', async () => {
    planFor = (who) => keptPlan(who, 'test.flag');
    const query = sel(Task.query().accessible('task:read'));
    await as(alice, () => query);

    expect(readOf(query)).to.deep.equal({ kind: 'refused', reason: 'the plan term test.flag cannot name the tags its rows rest on (FlagTerm has no cacheTags)' });
  });

  it('leaves a run uncached when the plan may not be kept, and refuses an env and .within() alone', async () => {
    planFor = () => ({ kind: 'filter', permit: [{ op: 'test.tagged', args: { flag: 'green' } }], deny: [] });
    const plain = sel(Task.query().accessible('task:read'));
    await as(alice, () => plain);
    expect(readOf(plain)).to.deep.equal({ kind: 'uncached', reason: 'the access plan may not be kept beyond its request' });

    planFor = (who) => keptPlan(who);
    const withEnv = sel(Task.query().accessible('task:read', { env: { ip: '10.0.0.1' } }));
    const within = sel(Task.query().within({ type: 'project', id: 'p1' }));
    await as(alice, () => withEnv);
    await as(alice, () => within);
    expect([readOf(withEnv)?.kind, readOf(within)?.kind]).to.deep.equal(['refused', 'refused']);
  });

  it('leaves a run uncached, logging nothing, when the changes do not reach the cache or there is no renderer', async () => {
    // Every filtered run is described, so a warning here would reach every app that lists without a result cache.
    const warned = sinon.stub(DI.resolve<Log>(Log, ['authz-orm']), 'warnOnce');
    tags.on = false;
    const run = async (): Promise<PrincipalRead | undefined> => {
      const query = sel(Task.query().accessible('task:read'));
      await as(alice, () => query);
      return readOf(query);
    };
    expect(await run()).to.deep.equal({ kind: 'uncached', reason: 'the changes of authz domain root do not reach the cache: its ChangeBus is not MessageBusChangeBus' });

    dropTags();
    dropTags = () => undefined;
    const none = await run();
    expect(none).to.deep.include({ kind: 'uncached' });
    expect(JSON.stringify(none)).to.match(/install @spinajs\/authz-cache/);
    expect(warned.called).to.equal(false);
  });

  it("names the tags of the plan's deny terms too", async () => {
    planFor = (who) => ({ ...keptPlan(who), deny: [{ op: 'test.tagged', args: { flag: 'red' } }] });
    const query = sel(Task.query().accessible('task:read'));
    await as(alice, () => query);
    const read = readOf(query);

    if (read?.kind !== 'read') throw new Error(`not described: ${JSON.stringify(read)}`);
    expect(read.tags).to.include('root|flag:red');
  });

  it('refuses .withAccess() and .withFields(), whose columns are decided per row', async () => {
    const withAccess = sel(Task.query().accessible('task:read').withAccess(['task:update']));
    const withFields = sel(Task.query().accessible('task:read')).withFields('task:read');
    await as(alice, () => withAccess);
    await as(alice, () => withFields);

    const reason = '.withAccess() and .withFields() add a column decided per row and principal';
    expect([readOf(withAccess), readOf(withFields)]).to.deep.equal([
      { kind: 'refused', reason },
      { kind: 'refused', reason },
    ]);
  });

  it("leaves a run uncached under a fields: 'filter-rows' route (AuthzRowFields)", async () => {
    const query = sel(Task.query().accessible('task:read'));
    await as(alice, () =>
      authzStorage().run({ ...authzStorage().getStore(), AuthzRowFields: true }, async () => {
        await query;
      }),
    );

    expect(readOf(query)).to.deep.equal({ kind: 'uncached', reason: 'the route filters fields per row (AuthzRowFields)' });
  });

  it('cuts the ttl at validUntil as it is now, and leaves a plan that has expired uncached', async () => {
    const until = (ms: number): AccessPlan => ({ kind: 'filter', permit: [{ op: 'test.tagged', args: { flag: 'green' } }], deny: [], validUntil: new Date(Date.now() + ms), cache: { key: 'key-alice', tags: ['*'], ttlMs: 30_000 } });
    planFor = () => until(5_000);
    const soon = sel(Task.query().accessible('task:read'));
    await as(alice, () => soon);
    const read = readOf(soon);
    if (read?.kind !== 'read') throw new Error(`not described: ${JSON.stringify(read)}`);
    expect(read.ttlMs).to.be.within(1, 5_000);

    planFor = () => until(-1);
    const expired = sel(Task.query().accessible('task:read'));
    await as(alice, () => expired);
    expect(readOf(expired)).to.deep.equal({ kind: 'uncached', reason: 'the access plan has expired' });
  });

  it('marks the statement as scoped to the principal where it filters, also when the mark of the method is gone', async () => {
    const query = sel(Task.query().accessible('task:read'));
    delete query.Context.principalScopes;
    await as(alice, () => query);

    expect(query.Context.principalScopes).to.deep.equal(['authz']);
  });

  it('describes an .accessible() sub-query on the sub-query; the statement that embeds it is only scoped', async () => {
    const inner = sel(Task.query().accessible('task:read'));
    inner.select('project_id');
    const outer = sel(Project.query()).whereIn('id', inner);
    const projects: ModelBase[] = await as(alice, () => outer);
    const read = readOf(inner);

    expect(projects).to.have.length(1);
    expect([outer.Context.principalScopes, readOf(outer)]).to.deep.equal([['authz'], undefined]);
    if (read?.kind !== 'read') throw new Error(`not described: ${JSON.stringify(read)}`);
    expect([read.key, read.tags, read.statements.length]).to.deep.equal(['key-alice', ['root|*', 'root|flag:green', 'root|subject:user:alice'], 1]);
  });

  it('refuses a sub-query whose term cannot name its tags', async () => {
    planFor = (who) => keptPlan(who, 'test.flag');
    const inner = sel(Task.query().accessible('task:read'));
    inner.select('project_id');
    await as(alice, () => sel(Project.query()).whereIn('id', inner));

    expect(readOf(inner)).to.deep.include({ kind: 'refused' });
  });
});
