import * as chai from 'chai';
import 'mocha';

import { AuthzConfigError, GLOBAL, ResourceAdapter, SYSTEM, currentPrincipal, runWithPrincipal } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import { QueryMiddleware, SelectQueryBuilder } from '@spinajs/orm';
import type { ModelBase, QueryBuilder } from '@spinajs/orm';

import { OrmResourceAdapter } from '../src/adapter.js';
import { AccessResource, Owner, Parent, Self, registerAccessResource } from '../src/index.js';
import { TestDb } from './support/db.js';
import type { Dialect } from './support/db.js';
import { createAncestorTable, dropAncestorTable, insertLinks } from './support/ancestors.js';

const expect = chai.expect;

const user = (id: string): Principal => ({ type: 'user', id, authenticated: true, source: 'test', attributes: {} });
const agent: Principal = { type: 'agent', id: 'alice', authenticated: true, source: 'test', attributes: {} };

/** Rejects with `what` when `work` has not settled after `ms`, so a hang fails its own test instead of reaching mocha's timeout. */
async function within<T>(ms: number, what: string, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: still running after ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([work, expired]);
  } finally {
    clearTimeout(timer);
  }
}

describe('OrmResourceAdapter', function () {
  this.timeout(60000);
  let db: TestDb;
  let pg = false;
  const adapter = new OrmResourceAdapter();

  before(async () => {
    pg = await TestDb.postgresReachable();
    db = await TestDb.open({ postgres: pg });
  });

  after(async () => {
    await db?.close();
  });

  it('is the ResourceAdapter DI registers', async () => {
    expect(DI.getRegisteredTypes(ResourceAdapter)).to.include(OrmResourceAdapter);
    expect(adapter.kind).to.equal('orm');
  });

  for (const dialect of ['sqlite', 'postgres'] as const satisfies readonly Dialect[]) {
    describe(dialect, () => {
      let Task: typeof ModelBase;

      before(function () {
        if (dialect === 'postgres' && !pg) this.skip();
      });

      beforeEach(async () => {
        await createAncestorTable(db, dialect);
        Task = await db.define(
          {
            name: 'Task',
            columns: { id: 'INTEGER', project_id: 'TEXT', owner: 'TEXT', title: 'TEXT' },
            rows: [
              { id: 7, project_id: 'p1', owner: 'alice', title: 'a' },
              { id: 8, project_id: 'p2', owner: 'bob', title: 'b' },
            ],
            decorate: (cls, proto) => {
              AccessResource('task')(cls);
              Parent('project')(proto, 'project_id');
              Owner()(proto, 'owner');
            },
          },
          dialect,
        );
        await db.define(
          {
            name: 'User',
            columns: { Uuid: 'TEXT' },
            rows: [{ id: 'u1', Uuid: 'alice' }],
            decorate: (cls, proto) => {
              AccessResource('user')(cls);
              Self()(proto, 'Uuid');
            },
          },
          dialect,
        );
        await insertLinks(db.driver(dialect), ['task:7>project:p1@1', 'task:7>org:o1@2', 'task:8>project:p2@1']);
      });

      afterEach(async () => {
        await db.clear();
        await dropAncestorTable(db, dialect);
      });

      it('load and ancestors settle beside a nested transaction that asks for the same ref in the same request, however late it starts', async () => {
        const driver = db.driver(dialect);
        const ref = { type: 'task', id: '7' };
        for (const what of ['load', 'ancestors'] as const) {
          const call = () => (what === 'load' ? adapter.load(ref) : adapter.ancestors(ref));
          for (let ticks = 0; ticks <= 60; ticks++) {
            const nested = async (): Promise<void> => {
              for (let i = 0; i < ticks; i++) await Promise.resolve();
              await driver.transaction(async () => {
                await call();
              });
            };
            await within(10000, `${what} beside a nested ${what} of the same ref, ${ticks} microtasks later`, runWithPrincipal(user('u1'), () => driver.transaction(() => Promise.all([call(), nested()]))));
          }
        }
        expect(await runWithPrincipal(user('u1'), () => adapter.ancestors(ref))).to.deep.equal([ref, { type: 'project', id: 'p1' }, { type: 'org', id: 'o1' }, GLOBAL]);
      });

      it('lists the registered types and accepts their rows only', async () => {
        expect(adapter.types).to.include.members(['task', 'user']);
        expect(adapter.accepts({})).to.equal(false);
        const loaded = (await adapter.load({ type: 'task', id: '7' })) as ModelBase;
        expect(adapter.accepts(loaded)).to.equal(true);
        expect(adapter.refOf(loaded)).to.deep.equal({ type: 'task', id: '7' });
      });

      it('ancestors: self, the table rows by depth, GLOBAL; null for an unknown row; type level for a ref without id', async () => {
        expect(await adapter.ancestors({ type: 'task', id: '7' })).to.deep.equal([{ type: 'task', id: '7' }, { type: 'project', id: 'p1' }, { type: 'org', id: 'o1' }, GLOBAL]);
        expect(await adapter.ancestors({ type: 'user', id: 'u1' })).to.deep.equal([{ type: 'user', id: 'u1' }, GLOBAL]);
        expect(await adapter.ancestors({ type: 'task', id: '99' })).to.equal(null);
        expect(await adapter.ancestors({ type: 'task', id: 'not-a-number' })).to.equal(null);
        expect(await adapter.ancestors({ type: 'task' })).to.deep.equal([{ type: 'task' }, GLOBAL]);
      });

      it('an id beyond the key column range is a missing row, not a failed query', async () => {
        // INTEGER is 32-bit on Postgres, which fails the whole query on an out-of-range bind.
        const far = '99999999999';
        const out = await adapter.ancestorsMany([{ type: 'task', id: '7' }, { type: 'task', id: far }]);
        expect(out.get(`task:${far}`)).to.equal(null);
        expect(out.get('task:7')).to.deep.equal([{ type: 'task', id: '7' }, { type: 'project', id: 'p1' }, { type: 'org', id: 'o1' }, GLOBAL]);
        expect(await adapter.ancestors({ type: 'task', id: '-99999999999' })).to.equal(null);
        expect([...(await adapter.loadMany([{ type: 'task', id: '8' }, { type: 'task', id: far }])).keys()]).to.deep.equal(['task:8']);
      });

      it('ancestorsMany answers a batch by resourceKey', async () => {
        const out = await adapter.ancestorsMany([{ type: 'task', id: '7' }, { type: 'task', id: '8' }, { type: 'task', id: '9' }, { type: 'user', id: 'u1' }]);
        expect([...out.keys()].sort()).to.deep.equal(['task:7', 'task:8', 'task:9', 'user:u1']);
        expect(out.get('task:8')).to.deep.equal([{ type: 'task', id: '8' }, { type: 'project', id: 'p2' }, GLOBAL]);
        expect(out.get('task:9')).to.equal(null);
      });

      it('ancestors: a resource of a partial type exists without a row, until a full class of the type is registered', async () => {
        const place = (cls: typeof ModelBase, proto: object) => {
          AccessResource('tenant', { partial: true })(cls);
          Parent('region')(proto, 'region_id');
        };
        await db.define({ name: 'Placement', columns: { region_id: 'TEXT' }, rows: [{ id: 'acme', region_id: 'eu' }], decorate: place }, dialect);
        await insertLinks(db.driver(dialect), ['tenant:acme>region:eu@1']);
        const acme = { type: 'tenant', id: 'acme' };
        const plain = { type: 'tenant', id: 'plain' };
        expect(await adapter.ancestors(acme)).to.deep.equal([acme, { type: 'region', id: 'eu' }, GLOBAL]);
        expect(await adapter.ancestors(plain)).to.deep.equal([plain, GLOBAL]);
        expect(Object.fromEntries(await adapter.ancestorsMany([plain, { type: 'task', id: '404' }]))).to.deep.equal({ 'tenant:plain': [plain, GLOBAL], 'task:404': null });
        expect(await adapter.load(plain)).to.equal(null);

        await db.define({ name: 'Tenant', columns: {}, rows: [{ id: 'other' }], decorate: (cls) => AccessResource('tenant')(cls) }, dialect);
        expect(await adapter.ancestors(plain)).to.equal(null);
        expect(await adapter.ancestors({ type: 'tenant', id: 'other' })).to.deep.equal([{ type: 'tenant', id: 'other' }, GLOBAL]);
      });

      it('ancestors: a partial type answers null for an id the database matches to a row of another spelling, alone or in a batch', async () => {
        const [stored, other, free] = dialect === 'postgres' ? ['0b5a6d5e-0000-4000-8000-00000000000a', '0B5A6D5E-0000-4000-8000-00000000000A', '0b5a6d5e-0000-4000-8000-00000000000b'] : ['acme', 'ACME', 'plain'];
        const place = (cls: typeof ModelBase, proto: object) => {
          AccessResource('tenant', { partial: true })(cls);
          Parent('region')(proto, 'region_id');
        };
        await db.define({ name: 'Placement', columns: { id: dialect === 'postgres' ? 'UUID' : 'TEXT COLLATE NOCASE', region_id: 'TEXT' }, rows: [{ id: stored, region_id: 'eu' }], decorate: place }, dialect);
        await insertLinks(db.driver(dialect), [`tenant:${stored}>region:eu@1`]);
        const ref = (id: string) => ({ type: 'tenant', id });
        expect(await adapter.ancestors(ref(other))).to.equal(null);
        expect(Object.fromEntries(await adapter.ancestorsMany([other, stored, free].map(ref)))).to.deep.equal({
          [`tenant:${other}`]: null,
          [`tenant:${stored}`]: [ref(stored), { type: 'region', id: 'eu' }, GLOBAL],
          [`tenant:${free}`]: [ref(free), GLOBAL],
        });
      });

      it('ancestors: a partial type settles a batch of ids in another letter case in a few queries', async () => {
        const id = (kind: string, i: number) => (dialect === 'postgres' ? `0b5a6d5e-0000-4000-8000-${kind}${String(i).padStart(11, '0')}` : `${kind}-${i}`);
        const numbers = Array.from({ length: 40 }, (_, i) => i);
        const Placement = await db.define({ name: 'Placement', columns: { id: dialect === 'postgres' ? 'UUID' : 'TEXT COLLATE NOCASE', region_id: 'TEXT' }, rows: numbers.map((i) => ({ id: id('a', i), region_id: 'eu' })), decorate: (cls) => AccessResource('tenant', { partial: true })(cls) }, dialect);
        let reads = 0;
        class CountReads extends QueryMiddleware {
          afterQueryCreation(): void {}
          beforeQueryExecution(query: QueryBuilder): void {
            if (query instanceof SelectQueryBuilder && query.Model === Placement) reads++;
          }
        }
        DI.register(CountReads).as(QueryMiddleware);
        DI.uncache(Array.ofType(QueryMiddleware));
        try {
          const ref = (text: string) => ({ type: 'tenant', id: text });
          const others = numbers.map((i) => id('a', i).toUpperCase());
          const free = numbers.map((i) => id('b', i));
          const answers = Object.fromEntries(await adapter.ancestorsMany([...others, ...free].map(ref)));
          expect(answers).to.deep.equal(Object.fromEntries([...others.map((o) => [`tenant:${o}`, null]), ...free.map((f) => [`tenant:${f}`, [ref(f), GLOBAL]])]));
          expect(reads).to.equal(4);
        } finally {
          DI.RootContainer.Registry.unregister(CountReads);
          DI.uncache(Array.ofType(QueryMiddleware));
        }
      });

      it('ancestors: a partial type answers null for an id its key column cannot hold', async () => {
        await db.define({ name: 'Placement', columns: { id: 'INTEGER', region_id: 'TEXT' }, rows: [{ id: 7, region_id: 'eu' }], decorate: (cls) => AccessResource('tenant', { partial: true })(cls) }, dialect);
        for (const id of ['07', 'acme']) expect(await adapter.ancestors({ type: 'tenant', id }), id).to.equal(null);
        expect(await adapter.ancestors({ type: 'tenant', id: '8' })).to.deep.equal([{ type: 'tenant', id: '8' }, GLOBAL]);
      });

      it('ancestors: a partial type answers null for a placed resource whose row a query middleware hides', async () => {
        const Placement = await db.define({ name: 'Placement', columns: { region_id: 'TEXT' }, rows: [{ id: 'acme', region_id: 'eu' }], decorate: (cls, proto) => { AccessResource('tenant', { partial: true })(cls); Parent('region')(proto, 'region_id'); } }, dialect);
        await insertLinks(db.driver(dialect), ['tenant:acme>region:eu@1']);
        class HidePlacements extends QueryMiddleware {
          afterQueryCreation(): void {}
          beforeQueryExecution(query: QueryBuilder): void {
            if (query instanceof SelectQueryBuilder && query.Model === Placement) query.where('id', 'none');
          }
        }
        DI.register(HidePlacements).as(QueryMiddleware);
        DI.uncache(Array.ofType(QueryMiddleware));
        try {
          expect(await adapter.ancestors({ type: 'tenant', id: 'acme' })).to.equal(null);
          expect(await adapter.ancestors({ type: 'tenant', id: 'plain' })).to.deep.equal([{ type: 'tenant', id: 'plain' }, GLOBAL]);
        } finally {
          DI.RootContainer.Registry.unregister(HidePlacements);
          DI.uncache(Array.ofType(QueryMiddleware));
        }
      });

      it('load and loadMany read rows by resourceKey; the caller keeps its principal', async () => {
        const row = (await adapter.load({ type: 'task', id: '7' })) as ModelBase & { title: string };
        expect(row.title).to.equal('a');
        expect(currentPrincipal()).to.not.equal(SYSTEM);
        const many = await adapter.loadMany([{ type: 'task', id: '7' }, { type: 'task', id: '8' }, { type: 'task', id: '42' }]);
        expect([...many.keys()].sort()).to.deep.equal(['task:7', 'task:8']);
        expect(await adapter.load({ type: 'task', id: '42' })).to.equal(null);
      });

      it('relations: owner and self compare the column with a user id', async () => {
        const rels = adapter.relations();
        const owner = rels.find((r) => r.type === 'task' && r.relation === 'owner')!;
        const self = rels.find((r) => r.type === 'user' && r.relation === 'self')!;
        expect(await owner.holds(user('alice'), { type: 'task', id: '7' })).to.equal(true);
        expect(await owner.holds(user('bob'), { type: 'task', id: '7' })).to.equal(false);
        expect(await owner.holds(agent, { type: 'task', id: '7' })).to.equal(false);
        expect(await owner.holds(user('alice'), { type: 'task', id: '404' })).to.equal(false);
        expect(await self.holds(user('alice'), { type: 'user', id: 'u1' })).to.equal(true);
        expect(await self.holds(user('bob'), { type: 'user', id: 'u1' })).to.equal(false);
        expect(rels.some((r) => r.type === 'user' && r.relation === 'owner')).to.equal(false);
      });

      it('relations: an owner with a type column holds for that principal type only', async () => {
        const Job = await db.define({ name: 'Job', columns: { InitiatorId: 'TEXT', InitiatorType: 'TEXT' }, rows: [{ id: 'j1', InitiatorId: 'alice', InitiatorType: 'agent' }] }, dialect);
        registerAccessResource(Job, 'job', { owner: { column: 'InitiatorId', typeColumn: 'InitiatorType' } });
        const owner = adapter.relations().find((r) => r.type === 'job' && r.relation === 'owner')!;
        expect(await owner.holds(agent, { type: 'job', id: 'j1' })).to.equal(true);
        expect(await owner.holds(user('alice'), { type: 'job', id: 'j1' })).to.equal(false);
      });

      it('permissions: <type>:read|create|update|delete per type', () => {
        const names = adapter.permissions().map((p) => p.name);
        expect(names).to.include.members(['task:read', 'task:create', 'task:update', 'task:delete', 'user:read']);
        expect(adapter.permissions().find((p) => p.name === 'task:read')).to.deep.equal({ name: 'task:read', resource: 'task', action: 'read', types: ['task'] });
      });

      it('refOf refuses a row without a primary key value', () => {
        const blank = new (Task as unknown as new () => ModelBase)();
        expect(() => adapter.refOf(blank)).to.throw(AuthzConfigError, /primary key/);
      });
    });
  }
});
