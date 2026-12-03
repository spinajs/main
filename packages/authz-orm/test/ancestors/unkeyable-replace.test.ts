import * as chai from 'chai';
import 'mocha';

import { AuthzConfigError, ChangeBus, ScopeForgetter, resourceKey } from '@spinajs/authz';
import type { AuthzChange, AuthzEvent, ResourceRef } from '@spinajs/authz';
import { RecordingChangeBus, testHost } from '@spinajs/authz-testing';
import { InsertBehaviour, InsertQueryBuilder, createQuery } from '@spinajs/orm';
import type { ModelBase } from '@spinajs/orm';

import { AccessResource, Parent } from '../../src/index.js';
import { createAncestorTable, dropAncestorTable } from '../support/ancestors.js';
import { TestDb } from '../support/db.js';
import { asSystem } from '../support/system.js';

const expect = chai.expect;

type M = typeof ModelBase & { insert(v: object | object[], behaviour?: InsertBehaviour): Promise<unknown> };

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
const refusal = (model: string) =>
  `authz-orm: an orReplace() of ${model} whose rows the write capture cannot read would keep the grants of the row it deletes; replace through the primary key or a single-column unique key, or delete and insert`;

describe('an orReplace() whose rows the write capture cannot read', function () {
  this.timeout(60000);
  let db: TestDb;
  let store: GrantStore;
  let Solo: M;
  let Leaf: M;
  let Keyed: M;
  let Plain: M;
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
    // A unique index over two columns: the capture cannot read the rows a replace conflicts with.
    Solo = (await db.define({ name: 'Solo', columns: { code: 'TEXT', kind: 'TEXT' }, decorate: (c) => AccessResource('solo')(c) })) as M;
    Leaf = (await db.define({
      name: 'Leaf',
      columns: { code: 'TEXT', kind: 'TEXT', org_id: 'TEXT' },
      decorate: (c, proto) => {
        AccessResource('leaf')(c);
        Parent('org')(proto, 'org_id');
      },
    })) as M;
    Plain = (await db.define({ name: 'Plain', columns: { code: 'TEXT', kind: 'TEXT' } })) as M;
    Keyed = (await db.define({ name: 'Keyed', columns: { code: 'TEXT UNIQUE' }, decorate: (c) => AccessResource('keyed')(c) })) as M;
    for (const m of [Solo, Leaf, Plain]) await db.raw(`CREATE UNIQUE INDEX "ux_${db.table(m)}" ON "${db.table(m)}" ("code", "kind")`);
    await (await testHost.domains()).service('root');
    bus.subscribe((change) => published.push(change));
    await Solo.insert([{ id: 's1', code: 'k', kind: 'a' }, { id: 's2', code: 'j', kind: 'a' }]);
    await Leaf.insert([{ id: 'l1', code: 'k', kind: 'a', org_id: 'o1' }]);
    await Plain.insert([{ id: 'p1', code: 'k', kind: 'a' }]);
    await Keyed.insert([{ id: 'k1', code: 'k' }]);
    for (const key of ['solo:s1', 'solo:s2', 'solo:s5', 'leaf:l1', 'keyed:k1']) store.grants.set(key, BOTH);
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

  it('is refused and rolled back: the row it would delete and its grants stay, nothing is published', async () => {
    const error = await outcome(() => Solo.insert({ id: 's5', code: 'k', kind: 'a' }, InsertBehaviour.InsertOrReplace));
    await ticks();

    expect(error).to.be.instanceOf(AuthzConfigError).with.property('message', refusal(Solo.name));
    expect(await ids(Solo)).to.deep.equal(['s1', 's2']);
    expect([...store.grants.keys()]).to.deep.equal(['solo:s1', 'solo:s2', 'solo:s5', 'leaf:l1', 'keyed:k1']);
    expect(published).to.deep.equal([]);
  });

  it('is refused for a type with a @Parent too', async () => {
    const error = await outcome(() => Leaf.insert({ id: 'l5', code: 'k', kind: 'a', org_id: 'o2' }, InsertBehaviour.InsertOrReplace));
    await ticks();

    expect(error).to.be.instanceOf(AuthzConfigError).with.property('message', refusal(Leaf.name));
    expect(await ids(Leaf)).to.deep.equal(['l1']);
    expect(store.grants.get('leaf:l1')).to.deep.equal(BOTH);
    expect(published).to.deep.equal([]);
  });

  it('is refused for SYSTEM as well: the grants a deleted row keeps do not depend on who wrote', async () => {
    const error = await outcome(() => asSystem(() => createQuery(Solo, InsertQueryBuilder).query.values({ id: 's5', code: 'k', kind: 'a' }).orReplace()));

    expect(error).to.be.instanceOf(AuthzConfigError).with.property('message', refusal(Solo.name));
    expect(await ids(Solo)).to.deep.equal(['s1', 's2']);
  });

  it('leaves a replace of a model that is no access resource alone', async () => {
    await Plain.insert({ id: 'p5', code: 'k', kind: 'a' }, InsertBehaviour.InsertOrReplace);

    expect(await ids(Plain)).to.deep.equal(['p5']);
  });

  it('leaves a replace the capture can read alone: it forgets the row it deleted', async () => {
    await Keyed.insert({ id: 'k5', code: 'k' }, InsertBehaviour.InsertOrReplace);
    await ticks();

    expect(await ids(Keyed)).to.deep.equal(['k5']);
    expect(store.grants.has('keyed:k1')).to.equal(false);
    expect(published.map((p) => [...p.tags].sort())).to.deep.equal([['grants:keyed:k1', 'scope:keyed:k1']]);
  });

  it('leaves an upsert the capture cannot read that only updates alone: it deletes no row', async () => {
    await createQuery(Leaf, InsertQueryBuilder).query.values({ id: 'l1', code: 'k', kind: 'a', org_id: 'o2' }).onDuplicate(['code', 'kind']).update(['org_id']);

    expect((await db.rows(Leaf)).map((r) => [r.id, r.org_id])).to.deep.equal([['l1', 'o2']]);
  });
});
