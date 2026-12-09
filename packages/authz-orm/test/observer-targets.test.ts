import * as chai from 'chai';
import 'mocha';

import { ScopeForgetter, changeLog } from '@spinajs/authz';
import type { AdminContext, AuthzEvent, AuthzTx, ResourceRef } from '@spinajs/authz';
import { testHost } from '@spinajs/authz-testing';
import { DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { DeleteQueryBuilder, InsertQueryBuilder, UpdateQueryBuilder, WriteObserver, createQuery, writeStatementOf } from '@spinajs/orm';
import type { ModelBase, OrmDriver, QueryBuilder, WriteStatement } from '@spinajs/orm';

import { AncestorObserver } from '../src/ancestors/middleware.js';
import { ColumnChangeObserver } from '../src/changelog/column-hook.js';
import { ResourceHistoryGuard, UnrecordedResourceWrite } from '../src/history-guard.js';
import { AccessResource, Owner, Parent, registerAccessResource } from '../src/index.js';
import { ancestorLinks, createAncestorTable, dropAncestorTable } from './support/ancestors.js';
import { TestDb } from './support/db.js';

const expect = chai.expect;

type Model = typeof ModelBase;
type Case = readonly [name: string, build: () => QueryBuilder];

class NoopForgetter extends ScopeForgetter {
  async forget(_scope: ResourceRef, _ctx: AdminContext, _tx: AuthzTx): Promise<{ affected: number; tags: readonly string[]; events: readonly AuthzEvent[] }> {
    return { affected: 0, tags: [], events: [] };
  }
}

function statementOf(query: QueryBuilder): WriteStatement {
  const statement = writeStatementOf(query);
  if (!statement) throw new Error('not a model write');
  return statement;
}

/** The observers the write capture asks about this write. */
const observersOf = (query: QueryBuilder): WriteObserver[] => DI.resolve(Array.ofType(WriteObserver).for<WriteStatement>(statementOf(query)));

describe('authz-orm write observer registrations', function () {
  this.timeout(60000);
  let db: TestDb;
  let driver: OrmDriver;
  let Doc: Model;
  let SubDoc: Model;
  let Quiet: Model;
  let Plain: Model;
  let Shared: Model;
  const undo: (() => void)[] = [];

  before(async () => {
    db = await TestDb.open();
    driver = db.driver('sqlite');
  });

  after(async () => {
    await db?.close();
  });

  beforeEach(async () => {
    undo.push(testHost.registerInRoot(ScopeForgetter, testHost.instance(new NoopForgetter())));
    await (await testHost.domains()).service('root');
    await createAncestorTable(db, 'sqlite');
    Doc = await db.define({
      name: 'Doc',
      columns: { folder_id: 'TEXT', owner_id: 'TEXT' },
      decorate: (c, p) => {
        AccessResource('doc')(c);
        Parent('folder')(p, 'folder_id');
        Owner()(p, 'owner_id');
      },
    });
    SubDoc = await db.define({ name: 'SubDoc', base: Doc, columns: { folder_id: 'TEXT', owner_id: 'TEXT' } });
    Quiet = await db.define({
      name: 'Quiet',
      columns: { owner_id: 'TEXT' },
      decorate: (c, p) => {
        AccessResource('quiet', { changelog: false })(c);
        Owner()(p, 'owner_id');
      },
    });
    Plain = await db.define({ name: 'Plain', columns: { title: 'TEXT' } });
    Shared = await db.define({ name: 'Shared', columns: {}, table: db.table(Doc) });
  });

  afterEach(async () => {
    testHost.config().unset(['authz', 'orm', 'requireHistory']);
    await db.clear();
    await dropAncestorTable(db, 'sqlite');
    for (const fn of undo.splice(0).reverse()) fn();
    await testHost.resetRoot();
  });

  const writesOf = (label: string, model: () => Model): Case[] => [
    [`insert of ${label}`, () => createQuery(model(), InsertQueryBuilder).query],
    [`update of ${label}`, () => createQuery(model(), UpdateQueryBuilder).query],
    [`delete of ${label}`, () => createQuery(model(), DeleteQueryBuilder).query],
  ];

  const cases = (): Case[] => [
    ...writesOf('a resource', () => Doc),
    ...writesOf('a resource subclass', () => SubDoc),
    ...writesOf('a resource opted out of the changelog', () => Quiet),
    ...writesOf('a plain model', () => Plain),
    ...writesOf('a plain model on a resource table', () => Shared),
  ];

  const listedIn = (observer: Class<WriteObserver>): string[] => cases().filter(([, build]) => observersOf(build()).some((o) => o instanceof observer)).map(([name]) => name);

  // Each one declined every other write in interest(), which still decides for the writes listed here.
  const RESOURCE_WRITES = [...writesOf('a resource', () => Doc), ...writesOf('a resource subclass', () => SubDoc), ...writesOf('a resource opted out of the changelog', () => Quiet)].map(([name]) => name);

  for (const observer of [AncestorObserver, ColumnChangeObserver, ResourceHistoryGuard]) {
    it(`${observer.name}: listed for the writes of resource models and their subclasses only`, () => {
      expect(listedIn(observer)).to.deep.equal(RESOURCE_WRITES);
    });

    it(`${observer.name}: listed for a write whose model was registered after the builder was made`, async () => {
      const Late = await db.define({ name: 'Late', columns: { folder_id: 'TEXT' } });
      const query = createQuery(Late, InsertQueryBuilder).query;
      registerAccessResource(Late, 'late');
      expect(observersOf(query).some((o) => o instanceof observer)).to.equal(true);
    });
  }

  it('lists the conditional observers of a write in registration order', () => {
    const ours = new Set<unknown>([AncestorObserver, ColumnChangeObserver, ResourceHistoryGuard]);
    const order = observersOf(createQuery(Doc, InsertQueryBuilder).query)
      .map((o) => o.constructor)
      .filter((c) => ours.has(c));
    expect(order).to.deep.equal([AncestorObserver, ColumnChangeObserver, ResourceHistoryGuard]);
  });

  it('a model-less write reaches no observer: it is no write statement', () => {
    expect(writeStatementOf(driver.insert().into(db.table(Doc)))).to.equal(undefined);
    expect(writeStatementOf(driver.update().in(db.table(Doc)))).to.equal(undefined);
    expect(writeStatementOf(driver.del().from(db.table(Doc)))).to.equal(undefined);
  });

  it('AncestorObserver: links the rows of a builder made before its model was registered', async () => {
    const Late = await db.define({ name: 'Late', columns: { folder_id: 'TEXT' }, decorate: (_c, p) => Parent('folder')(p, 'folder_id') });
    const insert = createQuery(Late, InsertQueryBuilder).query.values({ id: 'l1', folder_id: 'f1' });
    registerAccessResource(Late, 'late');
    await insert;
    expect(await ancestorLinks(driver)).to.include('late:l1>folder:f1@1');
  });

  it('ColumnChangeObserver: logs the relation columns of a builder made before its model was registered', async () => {
    const Late = await db.define({ name: 'Late', columns: { owner_id: 'TEXT' }, decorate: (_c, p) => Owner()(p, 'owner_id') });
    const insert = createQuery(Late, InsertQueryBuilder).query.values({ id: 'l1', owner_id: 'u1' });
    registerAccessResource(Late, 'late');
    await insert;
    expect((await changeLog().since(0, { kinds: ['column'] })).map((e) => e.key)).to.include('late:l1#owner');
  });

  it('ResourceHistoryGuard: refuses an unrecorded write of a builder made before its model was registered', async () => {
    testHost.config().set(['authz', 'orm', 'requireHistory'], true);
    const Late = await db.define({ name: 'Late', columns: { owner_id: 'TEXT' }, decorate: (_c, p) => Owner()(p, 'owner_id') });
    const insert = createQuery(Late, InsertQueryBuilder).query.values({ id: 'l1', owner_id: 'u1' });
    registerAccessResource(Late, 'late');
    let refused: unknown;
    try {
      await insert;
    } catch (err) {
      refused = err;
    }
    expect(refused).to.be.instanceOf(UnrecordedResourceWrite);
    expect(await db.rows(Late)).to.deep.equal([]);
  });
});
