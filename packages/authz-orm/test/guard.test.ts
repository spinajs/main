import * as chai from 'chai';
import 'mocha';
import sinon from 'sinon';

import { AuthzConfigError, SYSTEM, authzStorage, runWithPrincipal } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { testHost } from '@spinajs/authz-testing';
import { DeleteQueryBuilder, HasMany, HasManyToMany, Ignore, ModelBase, OrmException, Recursive, Relation, SelectQueryBuilder, UpdateQueryBuilder, createQuery } from '@spinajs/orm';
import { DI } from '@spinajs/di';
import { Log, renderTemplate } from '@spinajs/log-common';

import { AccessGuardMiddleware, FRAMEWORK_FRAME } from '../src/guard/middleware.js';
import { guardMode } from '../src/guard/env.js';
import { AccessListMiddleware } from '../src/lists/middleware.js';
import { AccessResource } from '../src/index.js';
import { TestDb } from './support/db.js';

const expect = chai.expect;

const alice: Principal = { type: 'user', id: 'alice', authenticated: true, source: 'test', attributes: {} };
type W = Promise<ModelBase[]> & { first(): Promise<ModelBase | undefined>; where(...a: unknown[]): W; orWhere(...a: unknown[]): W };
type Marked = Promise<ModelBase[]> & { unscoped(reason: string): Promise<ModelBase[]>; accessible(permission: string): Promise<ModelBase[]> };
type M = typeof ModelBase & { query(): Marked; where(...a: unknown[]): W };

describe('authz-orm runtime guard', function () {
  this.timeout(60000);
  let db: TestDb;
  let Task: M;
  let Plain: M;
  const appEnv = process.env.APP_ENV;

  before(async () => {
    db = await TestDb.open();
  });

  after(async () => {
    await db?.close();
    if (appEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = appEnv;
  });

  beforeEach(async () => {
    Task = (await db.define({ name: 'Task', columns: { title: 'TEXT' }, rows: [{ id: 't1', title: 'a' }, { id: 't2', title: 'b' }], decorate: (c) => AccessResource('task')(c) })) as M;
    Plain = (await db.define({ name: 'Plain', columns: { title: 'TEXT' }, rows: [{ id: 'x', title: 'b' }] })) as M;
  });

  afterEach(async () => {
    testHost.config().unset(['process', 'env', 'APP_ENV']);
    sinon.restore();
    await db.clear();
  });

  const env = (value: string) => testHost.config().set(['process', 'env', 'APP_ENV'], value);
  const as = <T>(p: Principal, fn: () => Promise<T>) => runWithPrincipal(p, fn);

  it('reads the env like authn: test throws, development warns, anything else and unset are off', () => {
    expect(guardMode()).to.equal('off');
    env('test');
    expect(guardMode()).to.equal('throw');
    env('production');
    expect(guardMode()).to.equal('off');
    env('development');
    delete process.env.APP_ENV;
    expect(guardMode(), 'development that no source named is a fallback, so unset').to.equal('off');
    process.env.APP_ENV = 'development';
    expect(guardMode()).to.equal('warn');
  });

  it('in test, a select of an @AccessResource model without the helper is an AuthzConfigError', async () => {
    env('test');
    let err: unknown;
    try {
      await as(alice, async () => await Task.query());
    } catch (e) {
      err = e;
    }
    expect(err).to.be.instanceOf(AuthzConfigError);
    expect((err as Error).message).to.match(/\.accessible\(permission\), \.unscoped\(reason\) or runAs\(SYSTEM\)/);
  });

  it('lets through SYSTEM, marked builders, route @Unscoped, plain models and writes', async () => {
    env('test');
    expect(await runWithPrincipal(SYSTEM, async () => (await Task.query()).length)).to.equal(2);
    expect(await as(alice, async () => (await Plain.query()).length)).to.equal(1);
    const q = Task.query().unscoped('export');
    expect(await as(alice, async () => (await q).length)).to.equal(2);
    // The guard alone is under test here: the list middleware would plan this builder against a booted authz host.
    sinon.stub(AccessListMiddleware.prototype, 'beforeQueryExecution').resolves();
    const r = Task.query().accessible('task:read');
    expect(await as(alice, async () => (await r).length)).to.equal(2);
    await authzStorage().run({ Principal: alice, Unscoped: 'route' } as never, async () => {
      expect((await Task.query()).length).to.equal(2);
    });
  });

  describe('a class that extends a resource, without its own @Model()', () => {
    const errorOf = (run: () => Promise<unknown>): Promise<unknown> =>
      as(alice, run).then(
        () => undefined,
        (e: unknown) => e,
      );

    it('its queries are refused, and so is a relation to it', async () => {
      env('test');
      class Draft extends Task {
        @Ignore() public preview: string;
      }

      for (const run of [
        async () => await createQuery(Draft, SelectQueryBuilder).query,
        async () => await createQuery(Draft, UpdateQueryBuilder).query.update({ title: 'changed' }).where('id', 't1'),
        async () => await createQuery(Draft, DeleteQueryBuilder).query.where('id', 't1'),
      ]) {
        expect(await errorOf(run)).to.be.instanceOf(OrmException).with.property('message').that.contains('model Draft has no @Model() of its own');
      }
      expect(await db.rows(Task)).to.deep.equal([{ id: 't1', title: 'a' }, { id: 't2', title: 'b' }]);

      class Folder extends ModelBase {
        @HasMany(Draft, { foreignKey: 'title', primaryKey: 'id' }) public drafts: Relation<ModelBase, Folder>;
      }
      expect(await errorOf(() => db.define({ name: 'Folder', base: Folder, columns: {} }))).to.be.instanceOf(OrmException).with.property('message').that.contains('type Draft not found for relation drafts');
    });

    it('a relation that uses it as the junction model is refused', async () => {
      env('test');
      const Link = await db.define({ name: 'Link', columns: { board_id: 'TEXT', plain_id: 'TEXT' }, rows: [{ id: 'l1', board_id: 'b1', plain_id: 'x' }], decorate: (c) => AccessResource('link')(c) });
      class DraftLink extends Link {
        @Ignore() public preview: string;
      }
      class Base extends ModelBase {
        @HasManyToMany(DraftLink, Plain, { sourceModelPKey: 'id', targetModelPKey: 'id', junctionModelTargetPk: 'plain_id', junctionModelSourcePk: 'board_id' }) public plains: Relation<ModelBase, Base>;
      }
      const Board = await db.define({ name: 'Board', base: Base, columns: {}, rows: [{ id: 'b1' }] });

      expect(await errorOf(async () => await Board.populate('plains', 'b1'))).to.be.instanceOf(OrmException).with.property('message').that.contains('model DraftLink has no @Model() of its own');
    });
  });

  it('does not judge a sub-query: the statement around it is the one that returns rows', async () => {
    env('test');
    type S = Promise<ModelBase[]> & { select(column: string): S };
    type O = Promise<ModelBase[]> & { whereIn(column: string, values: S): O };
    const ids = (Task as unknown as { query(): S }).query().select('id');
    const plain = (Plain as unknown as { query(): O }).query().whereIn('id', ids);

    expect(await as(alice, async () => (await plain).length)).to.equal(0);
  });

  it('in development, warns once per call site', async () => {
    env('development');
    process.env.APP_ENV = 'development';
    // this.Log.warnOnce writes through the registered Log's own warn.
    const warn = sinon.stub(DI.resolve(Log, ['authz-orm']) as Log, 'warn');
    for (let i = 0; i < 3; i++) await as(alice, async () => await Task.query());
    await as(alice, async () => await Task.query());
    expect(warn.callCount).to.equal(2);
    expect(renderTemplate(warn.firstCall.args[1] as string, warn.firstCall.args[0] as unknown as Record<string, unknown>)).to.match(/guard\.test\.ts/);
  });

  it('takes the frames of the framework, whichever ORM driver package built the query, for no call site', () => {
    const framework = [
      'at AccessGuardMiddleware.afterQueryCreation (C:\\repo\\packages\\authz-orm\\lib\\mjs\\guard\\middleware.js:67:62)',
      'at SqliteOrmDriver.select (/srv/app/node_modules/@spinajs/orm-sqlite/lib/driver.js:40:3)',
      'at OracleOrmDriver.select (/srv/app/node_modules/@spinajs/orm-oracle/lib/driver.js:40:3)',
      'at createQuery (/srv/app/node_modules/@spinajs/orm/lib/builders.js:3422:9)',
      'at Container.resolve (/srv/app/node_modules/@spinajs/di/lib/container.js:10:1)',
    ];
    expect(framework.filter((frame) => !FRAMEWORK_FRAME.test(frame))).to.deep.equal([]);
    expect(FRAMEWORK_FRAME.test('at listTasks (C:\\app\\src\\tasks.ts:12:5)')).to.equal(false);
  });

  it('does not flag single-object loads by primary key', async () => {
    env('test');
    const T = Task as M & { get(pk: unknown): Promise<ModelBase>; findOrFail(pks: unknown[]): Promise<ModelBase[]> };
    expect(await as(alice, async () => ((await Task.where('id', 't1').first()) as unknown as { id: string }).id)).to.equal('t1');
    expect(await as(alice, async () => ((await T.get('t1')) as unknown as { id: string }).id)).to.equal('t1');
    expect(await as(alice, async () => (await T.findOrFail(['t1'])).length)).to.equal(1);
  });

  it('flags a select that is not exactly one primary-key equality', async () => {
    env('test');
    const T = Task as M & { findOrFail(pks: unknown[]): Promise<ModelBase[]> };
    const attempts: (() => Promise<unknown>)[] = [
      async () => await Task.where('title', 'a').first(),
      async () => await Task.where('id', 't1').orWhere('title', 'b'),
      async () => await Task.where('id', 't1').where('title', 'a'),
      async () => await T.findOrFail(['t1', 't2']),
      async () => await Task.where('id', '!=', 't1'),
    ];
    for (const [i, attempt] of attempts.entries()) {
      let err: unknown;
      try {
        await as(alice, attempt);
      } catch (e) {
        err = e;
      }
      expect(err, `attempt ${i}`).to.be.instanceOf(AuthzConfigError);
    }
  });

  describe('a recursive query', () => {
    type RQ = PromiseLike<ModelBase[]> & { unscoped(r: string): RQ; where(c: string, v: unknown): RQ; withRecursive(key: string, pk: string): RQ; populate(r: string, cb?: (this: RQ) => void): RQ };
    let Node: Omit<M, 'query' | 'where'> & { query(): RQ; where(c: string, v: unknown): RQ };
    let executed: sinon.SinonSpy;

    beforeEach(async () => {
      Node = await db.define({
        name: 'Node',
        columns: { parent_id: 'TEXT' },
        rows: [
          { id: 'n1', parent_id: null },
          { id: 'n2', parent_id: 'n1' },
          { id: 'n3', parent_id: 'n2' },
        ],
        decorate: (c, proto) => {
          AccessResource('node')(c);
          // What emitDecoratorMetadata records for a `Relation<…>` property.
          Reflect.defineMetadata('design:type', Relation, proto, 'children');
          (HasMany(c, { foreignKey: 'parent_id', primaryKey: 'id' }) as PropertyDecorator)(proto, 'children');
          (Recursive() as PropertyDecorator)(proto, 'children');
        },
      });
      executed = sinon.spy(db.driver('sqlite'), 'execute');
      env('test');
    });

    const outcome = async (fn: () => PromiseLike<ModelBase[]>): Promise<unknown> => {
      try {
        return (await fn()).length;
      } catch (e) {
        return e;
      }
    };

    it('anchored on one key is a subtree, not a single-object load, inside a route that checked the root too', async () => {
      const subtree = () => Node.where('id', 'n1').withRecursive('parent_id', 'id');
      const outside = await outcome(() => as(alice, async () => await subtree()));
      const inRoute = await outcome(() => authzStorage().run({ Principal: alice, AuthzDecision: { residual: { op: 'true' } } } as never, async () => await subtree()));
      for (const err of [outside, inRoute]) {
        expect(err).to.be.instanceOf(AuthzConfigError);
        expect((err as Error).message).to.match(/a recursive select of Node\S* .* runs without \.unscoped\(reason\) or runAs\(SYSTEM\)/);
      }
      expect(executed.callCount).to.equal(0);
    });

    it('a recursive populate of one row is refused like the query', async () => {
      const err = await outcome(() => as(alice, async () => await Node.where('id', 'n1').populate('children')));
      expect(err).to.be.instanceOf(AuthzConfigError);
      expect((err as Error).message).to.match(/recursive select/);
    });

    it('runs as SYSTEM, with .unscoped(reason) or in a populate callback that calls it', async () => {
      expect(await outcome(() => runWithPrincipal(SYSTEM, async () => await Node.where('id', 'n1').withRecursive('parent_id', 'id')))).to.equal(3);
      expect(await outcome(() => as(alice, async () => await Node.query().unscoped('tree export').where('id', 'n1').withRecursive('parent_id', 'id')))).to.equal(3);
      const [root] = (await as(alice, async () =>
        await Node.where('id', 'n1').populate('children', function () {
          this.unscoped('tree export');
        }),
      )) as unknown as { children: Iterable<unknown> }[];
      expect([...root.children]).to.have.length(1);
    });
  });

  it('is off in production', async () => {
    env('production');
    expect(await as(alice, async () => (await Task.query()).length)).to.equal(2);
  });

  it('is a QueryMiddleware at order 95', () => {
    expect(new AccessGuardMiddleware().order).to.equal(95);
  });
});
