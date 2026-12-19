import * as chai from 'chai';
import 'mocha';
import { DateTime } from 'luxon';

import { AuthorizationModel, ChangeBus, SYSTEM } from '@spinajs/authz';
import type { AuthzChange, AuthzService, DecisionRequest, EvaluationContext, Vote } from '@spinajs/authz';
import { FakeRbacModel, RecordingChangeBus, testHost, userPrincipal } from '@spinajs/authz-testing';
import { DI } from '@spinajs/di';
import { QueryMiddleware, SelectQueryBuilder, SoftDelete } from '@spinajs/orm';
import type { ModelBase, OrmDriver, QueryBuilder } from '@spinajs/orm';

import { AccessResource, Parent } from '../../src/index.js';
import { createAncestorTable, dropAncestorTable } from '../support/ancestors.js';
import { TestDb } from '../support/db.js';

const expect = chai.expect;

type M = typeof ModelBase & { insert(v: object | object[]): Promise<unknown>; update(v: object): { where(...a: unknown[]): Promise<unknown> }; destroy(id: unknown): Promise<unknown> };

const ticks = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
};

/** Counts the votes it was asked for, so a test can tell a cached decision from a new one. */
class CountingRbac extends FakeRbacModel {
  evaluations = 0;

  evaluate(req: DecisionRequest, ctx: EvaluationContext): Vote | Promise<Vote> {
    this.evaluations++;
    return super.evaluate(req, ctx);
  }
}

const alice = userPrincipal('alice');

describe('a soft delete and a restore of a resource', function () {
  this.timeout(60000);
  let db: TestDb;
  let driver: OrmDriver;
  let service: AuthzService;
  let model: CountingRbac;
  let Note: M;
  let Task: M;
  let Memo: M;
  const published: { change: AuthzChange; inTx: boolean }[] = [];
  const undo: (() => void)[] = [];

  const setConfig = (path: string[], value: unknown) => {
    const config = testHost.config();
    const prev = config.get<unknown>(path);
    config.set(path, value);
    undo.push(() => (prev === undefined ? config.unset(path) : config.set(path, prev)));
  };

  const canRead = async (id: string) => (await service.check({ principal: alice, permission: 'note:read', resource: { type: 'note', id } })).allowed;

  before(async () => {
    // A file run before this one may leave the root domain booted, and a booted domain refuses the types defined below.
    await testHost.resetRoot();
    db = await TestDb.open();
    driver = db.driver();
  });

  after(async () => {
    await db?.close();
  });

  beforeEach(async () => {
    const bus = new RecordingChangeBus();
    model = new CountingRbac({ roles: { viewer: ['note:read'] }, assignments: [{ subject: { type: alice.type, id: alice.id }, role: 'viewer', scope: { type: 'note', id: 'n1' } }] });
    published.length = 0;
    undo.push(testHost.registerInRoot(ChangeBus, testHost.instance(bus)));
    undo.push(testHost.registerInRoot(AuthorizationModel, testHost.named('rbac', testHost.instance(model))));
    setConfig(['authz', 'permissions'], { 'note:read': { types: ['note'] } });
    setConfig(['authz', 'models'], ['rbac']);
    setConfig(['authz', 'combine'], { default: { algorithm: 'deny-overrides', models: ['rbac'] } });
    await createAncestorTable(db, 'sqlite');
    Note = (await db.define({
      name: 'Note',
      columns: { title: 'TEXT', deleted_at: 'TEXT' },
      decorate: (c, proto) => {
        AccessResource('note')(c);
        (SoftDelete() as PropertyDecorator)(proto, 'deleted_at');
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
      columns: { deleted_at: 'TEXT' },
      decorate: (c, proto) => {
        AccessResource('memo')(c);
        (SoftDelete() as PropertyDecorator)(proto, 'deleted_at');
      },
    })) as M;
    service = await (await testHost.domains()).service('root');
    bus.subscribe((change) => published.push({ change, inTx: driver.Transactions.Current !== undefined }));
    await Note.insert([{ id: 'n1', title: 'a' }, { id: 'n2', title: 'b' }]);
    await Task.insert([{ id: 't1', note_id: 'n1' }]);
    await Memo.insert([{ id: 'm1' }]);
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

  it('drops the cached allow once the soft delete commits', async () => {
    expect(await canRead('n1')).to.equal(true);
    expect(await canRead('n1')).to.equal(true);
    expect(model.evaluations, 'the second check is answered from the decision cache').to.equal(1);

    await Note.destroy('n1');
    await ticks();

    expect(published.map((p) => [p.change.tags, p.inTx])).to.deep.equal([[['scope:note:n1'], false]]);
    expect(published[0].change).to.deep.include({ domain: 'root', actor: { type: SYSTEM.type, id: SYSTEM.id } });
    expect(await canRead('n1'), 'the row is gone for authz').to.equal(false);
  });

  it('drops the cached deny once the restore commits', async () => {
    await Note.destroy('n1');
    await ticks();
    expect(await canRead('n1')).to.equal(false);
    expect(await canRead('n1')).to.equal(false);
    published.length = 0;

    await Note.update({ deleted_at: null }).where('id', 'n1');
    await ticks();

    expect(published.map((p) => p.change.tags)).to.deep.equal([['scope:note:n1']]);
    expect(await canRead('n1')).to.equal(true);
  });

  it('publishes nothing for an update that keeps the row visible, and does not capture one that leaves the column alone', async () => {
    const selects: string[] = [];
    class SelectRecorder extends QueryMiddleware {
      afterQueryCreation(): void {}
      beforeQueryExecution(): void {}
      afterQueryExecution(query: QueryBuilder): void {
        if (query.Model === Note && query instanceof SelectQueryBuilder) selects.push('select');
      }
    }
    DI.register(SelectRecorder).as(QueryMiddleware);
    DI.uncache(Array.ofType(QueryMiddleware));
    undo.push(() => {
      DI.unregister(SelectRecorder);
      DI.uncache(Array.ofType(QueryMiddleware));
    });

    await Note.update({ title: 'c' }).where('id', 'n2');
    await ticks();
    expect(published).to.deep.equal([]);
    expect(selects, 'the write capture read no rows').to.deep.equal([]);
  });

  it('publishes a row hidden by a write that also names its unchanged parent', async () => {
    await Task.update({ note_id: 'n1', deleted_at: DateTime.utc() }).where('id', 't1');
    await ticks();

    expect(published.map((p) => p.change.tags)).to.deep.equal([['scope:task:t1']]);
  });

  it('publishes nothing for a soft delete of a row already soft-deleted', async () => {
    await Note.destroy('n2');
    await ticks();
    published.length = 0;

    await Note.destroy('n2');
    await ticks();
    expect(published).to.deep.equal([]);
  });

  it('publishes the soft delete of a resource that names no parent and that no @Parent names', async () => {
    await Memo.destroy('m1');
    await ticks();

    expect(published.map((p) => p.change.tags)).to.deep.equal([['scope:memo:m1']]);
  });
});
