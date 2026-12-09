import * as chai from 'chai';
import 'mocha';

import { AuthorizationModel, ChangeBus } from '@spinajs/authz';
import type { AuthzChange, AuthzService } from '@spinajs/authz';
import { FakeRbacModel, RecordingChangeBus, testHost, userPrincipal } from '@spinajs/authz-testing';
import { DI } from '@spinajs/di';
import { Archived, createQuery, extractModelDescriptor, InsertBehaviour, InsertQueryBuilder, QueryMiddleware, RawQuery, SelectQueryBuilder, SoftDelete, WriteCaptureLimitExceeded } from '@spinajs/orm';
import type { ModelBase, QueryBuilder } from '@spinajs/orm';

import { AccessResource, Parent } from '../../src/index.js';
import { createAncestorTable, dropAncestorTable } from '../support/ancestors.js';
import { TestDb } from '../support/db.js';

const expect = chai.expect;

type M = typeof ModelBase & {
  insert(v: object | object[], behaviour?: InsertBehaviour): Promise<unknown>;
  destroy(id: unknown): Promise<unknown>;
};

const ticks = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
};

const STAMP = '2026-01-01T00:00:00.000Z';
const alice = userPrincipal('alice');

describe('an upsert that hides or shows a resource', function () {
  this.timeout(60000);
  let db: TestDb;
  let service: AuthzService;
  let Note: M;
  let Task: M;
  let Memo: M;
  const published: AuthzChange[] = [];
  const undo: (() => void)[] = [];

  const setConfig = (path: string[], value: unknown) => {
    const config = testHost.config();
    const prev = config.get<unknown>(path);
    config.set(path, value);
    undo.push(() => (prev === undefined ? config.unset(path) : config.set(path, prev)));
  };

  const canRead = async (type: string, id: string) => (await service.check({ principal: alice, permission: 'item:read', resource: { type, id } })).allowed;
  const tags = () => published.map((p) => p.tags);

  before(async () => {
    // A file run before this one may leave the root domain booted, and a booted domain refuses the types defined below.
    await testHost.resetRoot();
    db = await TestDb.open();
  });

  after(async () => {
    await db?.close();
  });

  beforeEach(async () => {
    const bus = new RecordingChangeBus();
    const model = new FakeRbacModel({
      roles: { viewer: ['item:read'] },
      assignments: [
        { subject: { type: alice.type, id: alice.id }, role: 'viewer', scope: { type: 'memo', id: 'm1' } },
        { subject: { type: alice.type, id: alice.id }, role: 'viewer', scope: { type: 'note', id: 'n1' } },
      ],
    });
    published.length = 0;
    undo.push(testHost.registerInRoot(ChangeBus, testHost.instance(bus)));
    undo.push(testHost.registerInRoot(AuthorizationModel, testHost.named('rbac', testHost.instance(model))));
    setConfig(['authz', 'permissions'], { 'item:read': { types: ['note', 'task', 'memo'] } });
    setConfig(['authz', 'models'], ['rbac']);
    setConfig(['authz', 'combine'], { default: { algorithm: 'deny-overrides', models: ['rbac'] } });
    await createAncestorTable(db, 'sqlite');
    // Note: a type a @Parent names; Task: a type with a @Parent; Memo: neither.
    Note = (await db.define({
      name: 'Note',
      columns: { title: 'TEXT', code: 'TEXT', kind: 'TEXT', deleted_at: 'TEXT', archived_at: 'TEXT' },
      decorate: (c, proto) => {
        AccessResource('note')(c);
        (SoftDelete() as PropertyDecorator)(proto, 'deleted_at');
        (Archived() as PropertyDecorator)(proto, 'archived_at');
      },
    })) as M;
    Task = (await db.define({
      name: 'Task',
      columns: { note_id: 'TEXT', deleted_at: 'TEXT' },
      decorate: (c, proto) => {
        AccessResource('task')(c);
        Parent('note')(proto, 'note_id');
        (SoftDelete() as PropertyDecorator)(proto, 'deleted_at');
      },
    })) as M;
    Memo = (await db.define({
      name: 'Memo',
      columns: { title: 'TEXT', code: 'TEXT', kind: 'TEXT', deleted_at: 'TEXT', archived_at: 'TEXT' },
      decorate: (c, proto) => {
        AccessResource('memo')(c);
        (SoftDelete() as PropertyDecorator)(proto, 'deleted_at');
        (Archived() as PropertyDecorator)(proto, 'archived_at');
      },
    })) as M;
    service = await (await testHost.domains()).service('root');
    bus.subscribe((change) => published.push(change));
    await Note.insert([{ id: 'n1', title: 'a', code: 'k', kind: 'a' }]);
    await Task.insert([{ id: 't1', note_id: 'n1' }]);
    await Memo.insert([{ id: 'm1', title: 'a', code: 'k', kind: 'a' }]);
    await ticks();
    published.length = 0;
  });

  // Not resetHost: it would also empty the config TestDb put its connections in.
  afterEach(async () => {
    for (const fn of undo.splice(0).reverse()) fn();
    await testHost.resetRoot();
    await db.clear();
    await dropAncestorTable(db, 'sqlite');
  });

  it('drops the cached allow once an upsert soft-deletes a resource that names no parent and that no @Parent names', async () => {
    expect(await canRead('memo', 'm1')).to.equal(true);

    await Memo.insert({ id: 'm1', title: 'a', deleted_at: STAMP }, InsertBehaviour.InsertOrUpdate);
    await ticks();

    expect(tags()).to.deep.equal([['scope:memo:m1']]);
    expect(await canRead('memo', 'm1'), 'the row is gone for authz').to.equal(false);
  });

  it("publishes inside a caller's transaction only after it commits, and nothing when it rolls back", async () => {
    const driver = db.driver();
    let inside: AuthzChange[] = [];
    await driver.transaction(async () => {
      await Memo.insert({ id: 'm1', title: 'a', deleted_at: STAMP }, InsertBehaviour.InsertOrUpdate);
      await ticks();
      inside = [...published];
    });
    await ticks();
    expect(inside).to.deep.equal([]);
    expect(tags()).to.deep.equal([['scope:memo:m1']]);
    published.length = 0;

    await driver
      .transaction(async () => {
        await Memo.insert({ id: 'm1', title: 'a', deleted_at: null }, InsertBehaviour.InsertOrUpdate);
        throw new Error('rolled back');
      })
      .catch(() => undefined);
    await ticks();
    expect(published).to.deep.equal([]);
  });

  it('publishes a row with a @Parent that an upsert soft-deletes', async () => {
    await Task.insert({ id: 't1', note_id: 'n1', deleted_at: STAMP }, InsertBehaviour.InsertOrUpdate);
    await ticks();

    expect(tags()).to.deep.equal([['scope:task:t1']]);
  });

  it('drops the cached deny once an upsert restores a soft-deleted resource', async () => {
    await Memo.destroy('m1');
    await ticks();
    expect(await canRead('memo', 'm1')).to.equal(false);
    published.length = 0;

    await Memo.insert({ id: 'm1', title: 'a', deleted_at: null }, InsertBehaviour.InsertOrUpdate);
    await ticks();

    expect(tags()).to.deep.equal([['scope:memo:m1']]);
    expect(await canRead('memo', 'm1')).to.equal(true);
  });

  it('publishes a row of a type a @Parent names that an upsert archives', async () => {
    expect(await canRead('note', 'n1')).to.equal(true);

    await Note.insert({ id: 'n1', title: 'a', archived_at: STAMP }, InsertBehaviour.InsertOrUpdate);
    await ticks();

    expect(tags()).to.deep.equal([['scope:note:n1']]);
    expect(await canRead('note', 'n1')).to.equal(false);
  });

  it('publishes a row a replace shows again', async () => {
    await Memo.destroy('m1');
    await ticks();
    published.length = 0;

    await Memo.insert({ id: 'm1', title: 'b' }, InsertBehaviour.InsertOrReplace);
    await ticks();

    expect(tags()).to.deep.equal([['scope:memo:m1']]);
  });

  it('drops every decision for an upsert the capture cannot key that writes either column: it may reach a row it does not name', async () => {
    for (const m of [Memo, Note]) await db.raw(`CREATE UNIQUE INDEX "ux_${db.table(m)}" ON "${db.table(m)}" ("code", "kind")`);
    // A target of two columns: the capture cannot read the rows. The values name m9 and n9; the conflicts hide m1 and n1.
    const memo = createQuery(Memo, InsertQueryBuilder).query;
    await memo.values({ id: 'm9', code: 'k', kind: 'a', deleted_at: STAMP }).onDuplicate(['code', 'kind']).update(['deleted_at']);
    const note = createQuery(Note, InsertQueryBuilder).query;
    await note.values({ id: 'n9', code: 'k', kind: 'a', archived_at: STAMP }).onDuplicate(['code', 'kind']).update(['archived_at']);
    await ticks();

    expect(tags()).to.deep.equal([['*'], ['*']]);
  });

  it('publishes a row an upsert soft-deletes through a raw update column', async () => {
    const memo = createQuery(Memo, InsertQueryBuilder).query;
    await memo.values({ id: 'm1', title: 'a', deleted_at: STAMP }).onDuplicate('id').update([RawQuery.create('"deleted_at" = excluded."deleted_at"')]);
    await ticks();

    expect(tags()).to.deep.equal([['scope:memo:m1']]);
  });

  it('refuses an upsert of either column over more rows than db.WriteCapture.MaxRows, before it writes', async () => {
    setConfig(['db', 'WriteCapture', 'MaxRows'], 1);
    const memo = createQuery(Memo, InsertQueryBuilder).query;
    const refused = await memo
      .values([{ id: 'm1', deleted_at: STAMP }, { id: 'm2', deleted_at: STAMP }])
      .onDuplicate('id')
      .update(['deleted_at'])
      .then(
        () => undefined,
        (err: unknown) => err,
      );
    await ticks();

    expect(refused).to.be.instanceOf(WriteCaptureLimitExceeded);
    expect(await canRead('memo', 'm1')).to.equal(true);
    expect(published).to.deep.equal([]);
  });

  it('publishes nothing for an upsert that inserts a new row, hidden or not, as a plain insert does', async () => {
    await Memo.insert({ id: 'm2', title: 'a', deleted_at: null }, InsertBehaviour.InsertOrUpdate);
    await Memo.insert({ id: 'm3', title: 'a', deleted_at: STAMP }, InsertBehaviour.InsertOrUpdate);
    await Note.insert({ id: 'n2', title: 'a', archived_at: STAMP }, InsertBehaviour.InsertOrUpdate);
    await ticks();

    expect(published).to.deep.equal([]);
  });

  it('publishes nothing for an upsert that keeps the row visible', async () => {
    await Memo.insert({ id: 'm1', title: 'b', deleted_at: null }, InsertBehaviour.InsertOrUpdate);
    await Note.insert({ id: 'n1', title: 'b', archived_at: null }, InsertBehaviour.InsertOrUpdate);
    await Memo.insert({ id: 'm1', title: 'c', deleted_at: STAMP }, InsertBehaviour.InsertOrIgnore);
    await ticks();

    expect(published).to.deep.equal([]);
  });

  it('does not capture an upsert of a resource that names no parent and that no @Parent names when it cannot change visibility', async () => {
    const selects: string[] = [];
    class SelectRecorder extends QueryMiddleware {
      afterQueryCreation(): void {}
      beforeQueryExecution(): void {}
      afterQueryExecution(query: QueryBuilder): void {
        // The capture reads through a builder without a model, by the table name.
        if (query instanceof SelectQueryBuilder && query.Table === extractModelDescriptor(Memo)?.TableName) selects.push('select');
      }
    }
    DI.register(SelectRecorder).as(QueryMiddleware);
    DI.uncache(Array.ofType(QueryMiddleware));
    undo.push(() => {
      DI.unregister(SelectRecorder);
      DI.uncache(Array.ofType(QueryMiddleware));
    });

    await Memo.insert({ id: 'm1', title: 'b' }, InsertBehaviour.InsertOrUpdate);
    await Memo.insert({ id: 'm1', title: 'd', deleted_at: STAMP }, InsertBehaviour.InsertOrIgnore);
    await ticks();

    expect(published).to.deep.equal([]);
    expect(selects, 'the write capture read no rows').to.deep.equal([]);
  });
});
