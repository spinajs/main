import * as chai from 'chai';
import 'mocha';

import { AuthzConfigError, ChangeBus, ScopeForgetter, resourceKey } from '@spinajs/authz';
import type { AdminContext, AuthzChange, AuthzEvent, AuthzTx, ResourceRef } from '@spinajs/authz';
import { RecordingChangeBus, testHost } from '@spinajs/authz-testing';
import { InsertBehaviour, OrmDriver, SoftDelete } from '@spinajs/orm';
import type { ModelBase } from '@spinajs/orm';

import { AccessResource } from '../../src/index.js';
import { createAncestorTable, dropAncestorTable } from '../support/ancestors.js';
import { TestDb } from '../support/db.js';

const expect = chai.expect;

type M = typeof ModelBase & { insert(v: object | object[], behaviour?: InsertBehaviour): Promise<unknown> };

const ticks = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
};

/** Grants of principals per scope, kept the way a model's store keeps them: forgetting a scope removes all of them. */
class GrantStore extends ScopeForgetter {
  readonly grants = new Map<string, string[]>();
  readonly inOrmTransaction: boolean[] = [];

  forget(scope: ResourceRef, _ctx: AdminContext, tx: AuthzTx): Promise<{ affected: number; tags: readonly string[]; events: readonly AuthzEvent[] }> {
    this.inOrmTransaction.push(tx.driver instanceof OrmDriver && tx.driver.Transactions.Current !== undefined);
    const key = resourceKey(scope);
    const affected = this.grants.get(key)?.length ?? 0;
    this.grants.delete(key);
    return Promise.resolve({ affected, tags: [`grants:${key}`], events: [] });
  }

  grant(key: string, ...principals: string[]): void {
    this.grants.set(key, principals);
  }

  held(): Record<string, string[]> {
    return Object.fromEntries([...this.grants].sort(([a], [b]) => a.localeCompare(b)));
  }
}

const BOTH = ['user:alice', 'user:bob'];

describe('a replace that deletes a resource row', function () {
  this.timeout(60000);
  let db: TestDb;
  let store: GrantStore;
  let Memo: M;
  let Plain: M;
  let Pair: M;
  const published: AuthzChange[] = [];
  const undo: (() => void)[] = [];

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
    store = new GrantStore();
    published.length = 0;
    undo.push(testHost.registerInRoot(ChangeBus, testHost.instance(bus)));
    undo.push(testHost.registerInRoot(ScopeForgetter, testHost.instance(store)));
    await createAncestorTable(db, 'sqlite');
    // Each names no parent and no @Parent names it: the types whose inserts had no observer work.
    Memo = (await db.define({
      name: 'Memo',
      columns: { code: 'TEXT UNIQUE', title: 'TEXT', deleted_at: 'TEXT' },
      decorate: (c, proto) => {
        AccessResource('memo')(c);
        (SoftDelete() as PropertyDecorator)(proto, 'deleted_at');
      },
    })) as M;
    Plain = (await db.define({ name: 'Plain', columns: { code: 'TEXT UNIQUE' }, decorate: (c) => AccessResource('plain')(c) })) as M;
    Pair = (await db.define({ name: 'Pair', columns: { code: 'TEXT', kind: 'TEXT' }, decorate: (c) => AccessResource('pair')(c) })) as M;
    await db.raw(`CREATE UNIQUE INDEX "ux_${db.table(Pair)}" ON "${db.table(Pair)}" ("code", "kind")`);
    await (await testHost.domains()).service('root');
    bus.subscribe((change) => published.push(change));
    await Memo.insert([{ id: 'm1', code: 'k', title: 'a' }, { id: 'm2', code: 'j', title: 'b' }]);
    await Plain.insert([{ id: 'p1', code: 'k' }]);
    await Pair.insert([{ id: 'r1', code: 'k', kind: 'a' }]);
    // Grants may name an id before its row exists: the replace's new row m5 is one a cleanup of every row it wrote would hit.
    for (const key of ['memo:m1', 'memo:m2', 'memo:m5', 'plain:p1', 'plain:p5', 'pair:r1', 'pair:r5']) store.grant(key, ...BOTH);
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

  it('forgets the scopes of the row it deleted through a unique column and publishes them, as a delete does', async () => {
    await Memo.insert({ id: 'm5', code: 'k', title: 'c' }, InsertBehaviour.InsertOrReplace);
    await ticks();

    expect(store.held()).to.deep.equal({ 'memo:m2': BOTH, 'memo:m5': BOTH, 'pair:r1': BOTH, 'pair:r5': BOTH, 'plain:p1': BOTH, 'plain:p5': BOTH });
    expect(tags().map((t) => [...t].sort())).to.deep.equal([['grants:memo:m1', 'scope:memo:m1']]);
  });

  it('with DbAuthzAdminBackend forgets in the statement transaction, as a delete does', async () => {
    testHost.config().set(['authz', 'admin', 'backend'], 'DbAuthzAdminBackend');
    undo.push(() => testHost.config().unset(['authz', 'admin', 'backend']));

    await Memo.insert({ id: 'm5', code: 'k', title: 'c' }, InsertBehaviour.InsertOrReplace);
    await ticks();

    expect(store.inOrmTransaction).to.deep.equal([true]);
    expect(Object.keys(store.held())).to.not.include('memo:m1');
    expect(tags().map((t) => [...t].sort())).to.deep.equal([['grants:memo:m1', 'scope:memo:m1']]);
  });

  it('does the same for a type without a @SoftDelete or @Archived column', async () => {
    await Plain.insert({ id: 'p5', code: 'k' }, InsertBehaviour.InsertOrReplace);
    await ticks();

    expect(Object.keys(store.held())).to.deep.equal(['memo:m1', 'memo:m2', 'memo:m5', 'pair:r1', 'pair:r5', 'plain:p5']);
    expect(tags().map((t) => [...t].sort())).to.deep.equal([['grants:plain:p1', 'scope:plain:p1']]);
  });

  it('forgets and publishes nothing for a replace that inserts a new row', async () => {
    await Memo.insert({ id: 'm5', code: 'n', title: 'c' }, InsertBehaviour.InsertOrReplace);
    await Plain.insert({ id: 'p5', code: 'n' }, InsertBehaviour.InsertOrReplace);
    await ticks();

    expect(Object.keys(store.held())).to.have.length(7);
    expect(published).to.deep.equal([]);
  });

  it('forgets and publishes nothing when the replace rolls back', async () => {
    await db
      .driver()
      .transaction(async () => {
        await Memo.insert({ id: 'm5', code: 'k', title: 'c' }, InsertBehaviour.InsertOrReplace);
        throw new Error('rolled back');
      })
      .catch(() => undefined);
    await ticks();

    expect(Object.keys(store.held())).to.have.length(7);
    expect(published).to.deep.equal([]);
  });

  it('refuses a replace whose deleted row the capture cannot key (unkeyable-replace.test.ts)', async () => {
    const error = await Pair.insert({ id: 'r5', code: 'k', kind: 'a' }, InsertBehaviour.InsertOrReplace).then(
      () => undefined,
      (e: unknown) => e,
    );
    await ticks();

    expect(error).to.be.instanceOf(AuthzConfigError);

    expect(Object.keys(store.held())).to.have.length(7);
    expect(published).to.deep.equal([]);
  });
});
