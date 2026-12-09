import * as chai from 'chai';
import 'mocha';

import { AuthzConfigError, ChangeBus, ScopeForgetter, resourceKey } from '@spinajs/authz';
import type { AuthzChange, AuthzEvent, ResourceRef } from '@spinajs/authz';
import { RecordingChangeBus, testHost } from '@spinajs/authz-testing';
import { DeleteQueryBuilder, InsertBehaviour, SoftDelete, Uuid, createQuery } from '@spinajs/orm';
import type { ModelBase } from '@spinajs/orm';

import { AccessResource } from '../../src/index.js';
import { createAncestorTable, dropAncestorTable } from '../support/ancestors.js';
import { TestDb } from '../support/db.js';
import { asSystem } from '../support/system.js';

const expect = chai.expect;

type M = typeof ModelBase & { insert(v: object | object[], behaviour?: InsertBehaviour): Promise<unknown>; destroy(id: unknown): Promise<unknown> };

const ticks = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
};

/** Grants of principals per scope: forgetting a scope removes all of them. */
class GrantStore extends ScopeForgetter {
  readonly grants = new Map<string, string[]>();

  forget(scope: ResourceRef): Promise<{ affected: number; tags: readonly string[]; events: readonly AuthzEvent[] }> {
    const key = resourceKey(scope);
    const affected = this.grants.get(key)?.length ?? 0;
    this.grants.delete(key);
    return Promise.resolve({ affected, tags: [`grants:${key}`], events: [] });
  }
}

const BOTH = ['user:alice', 'user:bob'];
const refusal = (model: string, kind: string) =>
  `authz-orm: ${kind} of ${model} reaches rows whose key the write capture cannot read, so the grants of the rows it deletes could not be forgotten; give the rows of an access resource string, integer or @Uuid() keys`;

// A REAL key such as 1.5 has no key text: the write capture counts its row in keylessRows and cannot name it.
describe('a delete of rows whose key the write capture cannot read', function () {
  this.timeout(60000);
  let db: TestDb;
  let store: GrantStore;
  let Real: M;
  let Soft: M;
  let Coded: M;
  let Plain: M;
  let Keyed: M;
  let Big: M;
  const published: AuthzChange[] = [];
  const undo: (() => void)[] = [];

  const ids = async (model: M) => (await db.rows(model)).map((r) => r.id);
  const outcome = async (write: () => PromiseLike<unknown>) => {
    try {
      await write();
      return undefined;
    } catch (e) {
      return e;
    }
  };
  const del = (model: M) => createQuery(model, DeleteQueryBuilder).query;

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
    store = new GrantStore();
    published.length = 0;
    undo.push(testHost.registerInRoot(ChangeBus, testHost.instance(bus)));
    undo.push(testHost.registerInRoot(ScopeForgetter, testHost.instance(store)));
    await createAncestorTable(db, 'sqlite');
    Real = (await db.define({ name: 'Real', columns: { id: 'REAL', code: 'TEXT' }, decorate: (c) => AccessResource('real')(c) })) as M;
    Soft = (await db.define({
      name: 'Soft',
      columns: { id: 'REAL', deleted_at: 'TEXT' },
      decorate: (c, proto) => {
        AccessResource('soft')(c);
        (SoftDelete() as PropertyDecorator)(proto, 'deleted_at');
      },
    })) as M;
    Coded = (await db.define({ name: 'Coded', columns: { id: 'REAL', code: 'TEXT UNIQUE' }, decorate: (c) => AccessResource('coded')(c) })) as M;
    Plain = (await db.define({ name: 'Plain', columns: { id: 'REAL', code: 'TEXT' } })) as M;
    Keyed = (await db.define({ name: 'Keyed', columns: { code: 'TEXT' }, decorate: (c) => AccessResource('keyed')(c) })) as M;
    Big = (await db.define({ name: 'Big', columns: { id: 'INTEGER', code: 'TEXT' }, decorate: (c) => AccessResource('big')(c) })) as M;
    await (await testHost.domains()).service('root');
    bus.subscribe((change) => published.push(change));
    await db.raw(`INSERT INTO "${db.table(Real)}" (id, code) VALUES (1.5, 'x'), (7, 'x'), (2.5, 'y')`);
    await db.raw(`INSERT INTO "${db.table(Soft)}" (id, deleted_at) VALUES (1.5, NULL), (2.5, '2026-01-01T00:00:00.000Z')`);
    await db.raw(`INSERT INTO "${db.table(Coded)}" (id, code) VALUES (1.5, 'k'), (2.5, 'j')`);
    await db.raw(`INSERT INTO "${db.table(Plain)}" (id, code) VALUES (1.5, 'x'), (2.5, 'y')`);
    await Keyed.insert([{ id: 'k1', code: 'x' }, { id: 'k2', code: 'y' }, { id: 'k ', code: 's' }, { id: 'k', code: 't' }]);
    await db.raw(`INSERT INTO "${db.table(Big)}" (id, code) VALUES (9007199254740993, 'x'), (9007199254740992, 'y')`);
    for (const key of ['real:1.5', 'real:7', 'real:2.5', 'soft:1.5', 'soft:2.5', 'coded:1.5', 'coded:2.5', 'keyed:k1', 'keyed:k2', 'keyed:k ', 'keyed:k', 'big:9007199254740993', 'big:9007199254740992']) store.grants.set(key, BOTH);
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

  it('is refused and rolled back: the row and the grants of both principals stay, nothing is published', async () => {
    const error = await outcome(() => del(Real).where('id', 1.5));
    await ticks();

    expect(await ids(Real)).to.deep.equal([1.5, 7, 2.5]);
    expect(error).to.be.instanceOf(AuthzConfigError).with.property('message', refusal(Real.name, 'a delete'));
    expect(store.grants.get('real:1.5')).to.deep.equal(BOTH);
    expect(store.grants.get('real:2.5')).to.deep.equal(BOTH);
    expect(published).to.deep.equal([]);
  });

  it('refuses a where-delete that reaches a row with a key text too: neither row is deleted or forgotten', async () => {
    const error = await outcome(() => del(Real).where('code', 'x'));
    await ticks();

    expect(await ids(Real)).to.deep.equal([1.5, 7, 2.5]);
    expect(error).to.be.instanceOf(AuthzConfigError).with.property('message', refusal(Real.name, 'a delete'));
    expect([...store.grants.keys()].filter((k) => k.startsWith('real:'))).to.deep.equal(['real:1.5', 'real:7', 'real:2.5']);
    expect(published).to.deep.equal([]);
  });

  it('is refused for SYSTEM and an unscoped delete as well', async () => {
    const error = await outcome(() => asSystem(() => del(Real).unscoped('test').where('id', 1.5)));

    expect(await ids(Real)).to.deep.equal([1.5, 7, 2.5]);
    expect(error).to.be.instanceOf(AuthzConfigError).with.property('message', refusal(Real.name, 'a delete'));
  });

  it('refuses a hard delete of a soft-deleted row', async () => {
    const error = await outcome(() => del(Soft).where('id', 2.5));

    expect(await ids(Soft)).to.deep.equal([1.5, 2.5]);
    expect(error).to.be.instanceOf(AuthzConfigError).with.property('message', refusal(Soft.name, 'a delete'));
    expect(store.grants.get('soft:2.5')).to.deep.equal(BOTH);
  });

  it('refuses an orReplace() that deletes such a row through a unique column', async () => {
    const error = await outcome(() => Coded.insert({ id: 3, code: 'k' }, InsertBehaviour.InsertOrReplace));
    await ticks();

    expect(await ids(Coded)).to.deep.equal([1.5, 2.5]);
    expect(error).to.be.instanceOf(AuthzConfigError).with.property('message', refusal(Coded.name, 'an orReplace()'));
    expect(store.grants.get('coded:1.5')).to.deep.equal(BOTH);
    expect(published).to.deep.equal([]);
  });

  it('publishes every decision for a soft delete of such a row: its grants stay, as for any soft delete', async () => {
    await Soft.destroy(1.5);
    await ticks();

    expect((await db.rows(Soft)).map((r) => r.deleted_at === null)).to.deep.equal([false, false]);
    expect(store.grants.get('soft:1.5')).to.deep.equal(BOTH);
    expect(published.map((p) => p.tags)).to.deep.equal([['*']]);
  });

  it('leaves a delete of a model that is no access resource alone', async () => {
    await del(Plain).where('id', 1.5);

    expect(await ids(Plain)).to.deep.equal([2.5]);
  });

  it('leaves a delete whose rows the capture can key alone: it forgets the deleted row only', async () => {
    await del(Keyed).where('code', 'x');
    await ticks();

    expect(await ids(Keyed)).to.deep.equal(['k2', 'k ', 'k']);
    expect(store.grants.has('keyed:k1')).to.equal(false);
    expect(store.grants.get('keyed:k2')).to.deep.equal(BOTH);
    expect(published.map((p) => [...p.tags].sort())).to.deep.equal([['grants:keyed:k1', 'scope:keyed:k1']]);
  });

  it('forgets a key with trailing spaces exactly: the key without them keeps its grants', async () => {
    await del(Keyed).where('code', 's');
    await ticks();

    expect(await ids(Keyed)).to.deep.equal(['k1', 'k2', 'k']);
    expect(store.grants.has('keyed:k ')).to.equal(false);
    expect(store.grants.get('keyed:k')).to.deep.equal(BOTH);
  });

  // The driver reads such a key as a rounded number: this observer refuses the delete, and an ORM that refuses the
  // statement before it runs (or reads the key exactly and forgets it) passes as well.
  it('never leaves the grants of a deleted row with a key above the safe integer range, nor forgets the row its rounding names', async () => {
    const error = await outcome(() => del(Big).where('code', 'x'));
    await ticks();

    const kept = (await ids(Big)).map(String);
    expect(store.grants.get('big:9007199254740992')).to.deep.equal(BOTH);
    if (error === undefined) {
      expect(kept).to.have.length(1);
      expect(store.grants.has('big:9007199254740993')).to.equal(false);
    } else {
      expect(error).to.be.instanceOf(Error);
      expect(kept).to.have.length(2);
      expect(store.grants.get('big:9007199254740993')).to.deep.equal(BOTH);
    }
  });
});

type U = M & { get(id: unknown): Promise<ModelBase> };

// @Uuid() stores the key as 16 bytes; the write capture names such a row by its dashed uuid, the text the grants use.
describe('a delete of an access resource with a @Uuid() key', function () {
  this.timeout(60000);
  const U1 = '0b9a4d2e-1c3f-4a5b-8c7d-9e0f1a2b3c4d';
  const U2 = '0b9a4d2e-1c3f-4a5b-8c7d-9e0f1a2b3c4e';
  const U3 = '0b9a4d2e-1c3f-4a5b-8c7d-9e0f1a2b3c4f';
  let db: TestDb;
  let store: GrantStore;
  let Uu: U;
  let UuSoft: U;
  let Bytes: M;
  const published: AuthzChange[] = [];
  const undo: (() => void)[] = [];

  const codes = async (model: M) => (await db.rows(model)).map((r) => r.code);
  const del = (model: M) => createQuery(model, DeleteQueryBuilder).query;
  const outcome = async (write: () => PromiseLike<unknown>) => {
    try {
      await write();
      return undefined;
    } catch (e) {
      return e;
    }
  };
  const tags = () => published.map((p) => [...p.tags].sort());
  const forgotten = (type: string, id: string) => [[`grants:${type}:${id}`, `scope:${type}:${id}`]];

  before(async () => {
    await testHost.resetRoot();
    db = await TestDb.open();
  });

  after(async () => {
    await db?.close();
  });

  beforeEach(async () => {
    const bus = new RecordingChangeBus();
    store = new GrantStore();
    published.length = 0;
    undo.push(testHost.registerInRoot(ChangeBus, testHost.instance(bus)));
    undo.push(testHost.registerInRoot(ScopeForgetter, testHost.instance(store)));
    await createAncestorTable(db, 'sqlite');
    Uu = (await db.define({
      name: 'Uu',
      columns: { id: 'BLOB', code: 'TEXT UNIQUE' },
      decorate: (c, proto) => {
        AccessResource('uu')(c);
        (Uuid() as PropertyDecorator)(proto, 'id');
      },
    })) as U;
    UuSoft = (await db.define({
      name: 'UuSoft',
      columns: { id: 'BLOB', code: 'TEXT', deleted_at: 'TEXT' },
      decorate: (c, proto) => {
        AccessResource('uusoft')(c);
        (Uuid() as PropertyDecorator)(proto, 'id');
        (SoftDelete() as PropertyDecorator)(proto, 'deleted_at');
      },
    })) as U;
    // Bytes without a converter that names them: still refused.
    Bytes = (await db.define({ name: 'Bytes', columns: { id: 'BLOB', code: 'TEXT' }, decorate: (c) => AccessResource('bytes')(c) })) as M;
    await (await testHost.domains()).service('root');
    bus.subscribe((change) => published.push(change));
    await Uu.insert([{ id: U1, code: 'x' }, { id: U2, code: 'y' }]);
    await UuSoft.insert([{ id: U1, code: 'x' }, { id: U2, code: 'y' }]);
    await db.raw(`INSERT INTO "${db.table(Bytes)}" (id, code) VALUES (x'aa01', 'x'), (x'aa02', 'y')`);
    for (const key of [`uu:${U1}`, `uu:${U2}`, `uu:${U3}`, `uusoft:${U1}`, `uusoft:${U2}`, 'bytes:aa01']) store.grants.set(key, BOTH);
    await ticks();
    published.length = 0;
  });

  afterEach(async () => {
    for (const fn of undo.splice(0).reverse()) fn();
    await testHost.resetRoot();
    await db.clear();
    await dropAncestorTable(db, 'sqlite');
  });

  const deletes: [string, () => PromiseLike<unknown>][] = [
    [
      'an instance destroy()',
      async () => {
        await (await Uu.get(U1)).destroy();
      },
    ],
    ['a static destroy()', () => Uu.destroy(U1)],
    ['a where-delete', () => del(Uu).where('code', 'x')],
  ];
  for (const [title, write] of deletes) {
    it(`runs ${title}: the deleted row's grants are forgotten, the other row keeps its own`, async () => {
      await write();
      await ticks();

      expect(await codes(Uu)).to.deep.equal(['y']);
      expect(store.grants.has(`uu:${U1}`)).to.equal(false);
      expect(store.grants.get(`uu:${U2}`)).to.deep.equal(BOTH);
      expect(tags()).to.deep.equal(forgotten('uu', U1));
    });
  }

  it('runs an orReplace() that deletes a row through a unique column, and forgets that row only', async () => {
    await Uu.insert({ id: U3, code: 'x' }, InsertBehaviour.InsertOrReplace);
    await ticks();

    expect(await codes(Uu)).to.deep.equal(['y', 'x']);
    expect(store.grants.has(`uu:${U1}`)).to.equal(false);
    expect(store.grants.get(`uu:${U2}`)).to.deep.equal(BOTH);
    expect(tags()).to.deep.equal(forgotten('uu', U1));
  });

  it('runs an orReplace() of a row under its own uuid, which deletes nothing', async () => {
    await Uu.insert({ id: U1, code: 'x' }, InsertBehaviour.InsertOrReplace);
    await ticks();

    expect(await codes(Uu)).to.deep.equal(['y', 'x']);
    expect(store.grants.get(`uu:${U1}`)).to.deep.equal(BOTH);
    expect(tags()).to.deep.equal([]);
  });

  it('publishes a soft delete for that row, not for every decision', async () => {
    await UuSoft.destroy(U1);
    await ticks();

    expect(store.grants.get(`uusoft:${U1}`)).to.deep.equal(BOTH);
    expect(published.map((p) => p.tags)).to.deep.equal([[`scope:uusoft:${U1}`]]);
  });

  it('still refuses a delete of bytes that no converter names', async () => {
    const error = await outcome(() => del(Bytes).where('code', 'x'));

    expect(error).to.be.instanceOf(AuthzConfigError).with.property('message', refusal(Bytes.name, 'a delete'));
    expect(await codes(Bytes)).to.deep.equal(['x', 'y']);
    expect(store.grants.get('bytes:aa01')).to.deep.equal(BOTH);
  });
});
