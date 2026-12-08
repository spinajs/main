import * as chai from 'chai';
import 'mocha';

import { AuthzConfigError, runWithPrincipal } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { testHost } from '@spinajs/authz-testing';
import { DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { DeleteQueryBuilder, InsertQueryBuilder, QueryMethod, QueryMiddleware, SelectQueryBuilder, TruncateTableQueryBuilder, UpdateQueryBuilder, createQuery } from '@spinajs/orm';
import type { IQueryTarget, ModelBase, OrmDriver, QueryBuilder } from '@spinajs/orm';

import { AccessGuardMiddleware } from '../src/guard/middleware.js';
import { PastModelResourceWriteGuard } from '../src/history-guard.js';
import { AccessResource, registerAccessResource } from '../src/index.js';
import { AccessListMiddleware } from '../src/lists/middleware.js';
import { SubQueryMarksMiddleware } from '../src/lists/sub-query.js';
import { unregisterResource } from '../src/registry.js';
import { TestDb } from './support/db.js';

const expect = chai.expect;

const alice: Principal = { type: 'user', id: 'alice', authenticated: true, source: 'test', attributes: {} };
const APP_ENV = ['process', 'env', 'APP_ENV'];

type Model = typeof ModelBase;
type Case = readonly [name: string, build: () => QueryBuilder];

describe('authz-orm query middleware registrations', function () {
  this.timeout(60000);
  let db: TestDb;
  let driver: OrmDriver;
  let Doc: Model;
  let SubDoc: Model;
  let Plain: Model;

  before(async () => {
    db = await TestDb.open();
    driver = db.driver('sqlite');
  });

  after(async () => {
    await db?.close();
  });

  beforeEach(async () => {
    Doc = await db.define({ name: 'Doc', columns: { owner_id: 'TEXT' }, decorate: (c) => AccessResource('doc')(c) });
    SubDoc = await db.define({ name: 'SubDoc', base: Doc, columns: { owner_id: 'TEXT' } });
    Plain = await db.define({ name: 'Plain', columns: { title: 'TEXT' } });
  });

  afterEach(async () => {
    await db.clear();
  });

  const ofModel = (label: string, model: () => Model): Case[] => [
    [`select of ${label}`, () => createQuery(model(), SelectQueryBuilder).query],
    [`insert of ${label}`, () => createQuery(model(), InsertQueryBuilder).query],
    [`update of ${label}`, () => createQuery(model(), UpdateQueryBuilder).query],
    [`delete of ${label}`, () => createQuery(model(), DeleteQueryBuilder).query],
  ];

  // Every kind of builder the four middlewares were asked about before they were registered for some queries only.
  const cases = (): Case[] => [
    ...ofModel('a resource', () => Doc),
    ...ofModel('a resource subclass', () => SubDoc),
    ...ofModel('a plain model', () => Plain),
    ['model-less select of a resource table', () => driver.select().from(db.table(Doc))],
    ['model-less insert of a resource table', () => driver.insert().into(db.table(Doc))],
    ['model-less update of a resource table', () => driver.update().in(db.table(Doc))],
    ['model-less delete of a resource table', () => driver.del().from(db.table(Doc))],
    ['model-less truncate of a resource table', () => driver.truncate(db.table(Doc))],
    // What Doc.truncate() builds: no model.
    ['truncate as Model.truncate() builds it', () => createQuery(Doc, TruncateTableQueryBuilder, false).query.setTable(db.table(Doc))],
    ['schema builder on a resource table', () => driver.schema().dropTable(db.table(Doc))],
  ];

  const listedIn = (middleware: Class<QueryMiddleware>): string[] => cases().filter(([, build]) => build().checkMiddleware(middleware)).map(([name]) => name);

  it('AccessListMiddleware: every query of a resource model or a subclass of one, whatever its method', () => {
    expect(listedIn(AccessListMiddleware)).to.deep.equal([...ofModel('a resource', () => Doc), ...ofModel('a resource subclass', () => SubDoc)].map(([name]) => name));
  });

  // The hook decides by entryOf() when the query runs, so a model registered after the builder was made is still judged.
  it('AccessGuardMiddleware: the selects, updates and deletes of every model', () => {
    expect(listedIn(AccessGuardMiddleware)).to.deep.equal([
      'select of a resource',
      'update of a resource',
      'delete of a resource',
      'select of a resource subclass',
      'update of a resource subclass',
      'delete of a resource subclass',
      'select of a plain model',
      'update of a plain model',
      'delete of a plain model',
    ]);
  });

  it('PastModelResourceWriteGuard: every insert, update, delete and truncate, with a model or without one', () => {
    expect(listedIn(PastModelResourceWriteGuard)).to.deep.equal([
      'insert of a resource',
      'update of a resource',
      'delete of a resource',
      'insert of a resource subclass',
      'update of a resource subclass',
      'delete of a resource subclass',
      'insert of a plain model',
      'update of a plain model',
      'delete of a plain model',
      'model-less insert of a resource table',
      'model-less update of a resource table',
      'model-less delete of a resource table',
      'model-less truncate of a resource table',
      'truncate as Model.truncate() builds it',
    ]);
  });

  it('SubQueryMarksMiddleware: every select, update and delete, with a model or without one', () => {
    expect(listedIn(SubQueryMarksMiddleware)).to.deep.equal([
      'select of a resource',
      'update of a resource',
      'delete of a resource',
      'select of a resource subclass',
      'update of a resource subclass',
      'delete of a resource subclass',
      'select of a plain model',
      'update of a plain model',
      'delete of a plain model',
      'model-less select of a resource table',
      'model-less update of a resource table',
      'model-less delete of a resource table',
    ]);
  });

  it('lists none of them for a query without a method, and only the access list for one of a resource', () => {
    const listed = (target: IQueryTarget): string[] =>
      DI.resolve(Array.ofType(QueryMiddleware).for(target))
        .filter((m) => m instanceof AccessListMiddleware || m instanceof AccessGuardMiddleware || m instanceof PastModelResourceWriteGuard || m instanceof SubQueryMarksMiddleware)
        .map((m) => m.constructor.name);
    expect(listed({ model: undefined, table: db.table(Doc), method: undefined })).to.deep.equal([]);
    expect(listed({ model: Doc, table: db.table(Doc), method: undefined })).to.deep.equal(['AccessListMiddleware']);
    expect(listed({ model: Plain, table: db.table(Plain), method: QueryMethod.SCHEMA })).to.deep.equal([]);
  });

  describe('a model registered with registerAccessResource() after a query of it was built', () => {
    let Job: Model;

    beforeEach(async () => {
      Job = await db.define({ name: 'Job', columns: { owner_id: 'TEXT' } });
    });

    afterEach(() => unregisterResource(Job));

    it('gets the access list and the guard on every query built after the registration', () => {
      expect(createQuery(Job, SelectQueryBuilder).query.checkMiddleware(AccessListMiddleware)).to.equal(false);
      registerAccessResource(Job, 'job', { owner: 'owner_id' });
      const query = createQuery(Job, SelectQueryBuilder).query;
      expect(query.checkMiddleware(AccessListMiddleware)).to.equal(true);
      expect(query.checkMiddleware(AccessGuardMiddleware)).to.equal(true);
    });

    it('guards a select built before it and run after it', async () => {
      const early = createQuery(Job, SelectQueryBuilder).query;
      registerAccessResource(Job, 'job', { owner: 'owner_id' });
      testHost.config().set(APP_ENV, 'test');
      try {
        const err = await runWithPrincipal(alice, async () => await early).then(
          () => undefined,
          (e: unknown) => e,
        );
        expect(err).to.be.instanceOf(AuthzConfigError).with.property('message').that.contains(`a select of ${Job.name} (@AccessResource 'job') runs without`);
      } finally {
        testHost.config().unset(APP_ENV);
      }
    });

    it('refuses an access mark on a query built before it, whose list holds no access list to apply the mark', () => {
      const early = createQuery(Job, SelectQueryBuilder).query;
      const earlyUpdate = createQuery(Job, UpdateQueryBuilder).query;
      const earlyDelete = createQuery(Job, DeleteQueryBuilder).query;
      registerAccessResource(Job, 'job', { owner: 'owner_id' });
      const refusal = `the query holds no AccessListMiddleware to apply the mark (it was built before ${Job.name} was registered as an @AccessResource, or the middleware is not registered); build the query again`;
      expect(() => early.accessible('job:read')).to.throw(AuthzConfigError, `.accessible("job:read"): ${refusal}`);
      expect(() => early.unscoped('report')).to.throw(AuthzConfigError, `.unscoped("report"): ${refusal}`);
      expect(() => early.within({ type: 'job', id: 'j1' })).to.throw(AuthzConfigError, `.within(): ${refusal}`);
      expect(() => early.withAccess(['job:read'])).to.throw(AuthzConfigError, `.withAccess(): ${refusal}`);
      expect(() => early.withFields('job:read')).to.throw(AuthzConfigError, `.withFields("job:read"): ${refusal}`);
      expect(() => early.clone().accessible('job:read'), 'a clone takes the stale list').to.throw(AuthzConfigError, `.accessible("job:read"): ${refusal}`);
      expect(() => earlyUpdate.accessible('job:read')).to.throw(AuthzConfigError, `.accessible("job:read"): ${refusal}`);
      expect(() => earlyDelete.accessible('job:read')).to.throw(AuthzConfigError, `.accessible("job:read"): ${refusal}`);
    });

    it('takes a mark on a query built after it, and on one whose table was set again', () => {
      registerAccessResource(Job, 'job', { owner: 'owner_id' });
      expect(() => createQuery(Job, SelectQueryBuilder).query.accessible('job:read')).not.to.throw();
      expect(() => createQuery(Job, UpdateQueryBuilder).query.accessible('job:read')).not.to.throw();
      expect(() => createQuery(Job, SelectQueryBuilder).query.from(db.table(Job).toUpperCase()).accessible('job:read')).not.to.throw();
    });
  });
});
