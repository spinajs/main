import * as chai from 'chai';
import 'mocha';

import { AccessDenied, GLOBAL, SYSTEM, TRUE, runWithPrincipal } from '@spinajs/authz';
import type { Principal, ResourceRef } from '@spinajs/authz';
import { StaticModel, testHost } from '@spinajs/authz-testing';
import { DataException } from '@spinajs/orm';
import type { ModelBase } from '@spinajs/orm';

import { OrmResourceAdapter } from '../src/adapter.js';
import { readAncestors } from '../src/ancestors/read.js';
import { idLookup } from '../src/ids.js';
import { AccessResource } from '../src/index.js';
import { TestDb } from './support/db.js';
import type { Dialect } from './support/db.js';
import { createAncestorTable, dropAncestorTable, insertLinks } from './support/ancestors.js';

const expect = chai.expect;
const alice: Principal = { type: 'user', id: 'alice', authenticated: true, source: 'test', attributes: {} };
const NUL_ID = 'a\u0000b';

describe('An id no text column of the database can hold', function () {
  this.timeout(120000);
  let db: TestDb;
  const adapter = new OrmResourceAdapter();

  before(async () => {
    // A file before this one may leave the root domain booted: the types must be listed before the boot.
    await testHost.resetRoot();
    db = await TestDb.open({ pglite: true });
  });

  after(async () => {
    await db?.close();
  });

  afterEach(async () => {
    await testHost.resetRoot();
  });

  for (const dialect of ['sqlite', 'pglite'] as const satisfies readonly Dialect[]) {
    describe(dialect, () => {
      const models = new Map<string, typeof ModelBase>();

      beforeEach(async () => {
        await createAncestorTable(db, dialect);
        await db.useAuthz(dialect);
        for (const [type, decorate] of [
          ['task', AccessResource('task')],
          ['site', AccessResource('site', { rls: 'partial' })],
        ] as const) {
          models.set(type, await db.define({ name: type, columns: { title: 'TEXT' }, rows: [{ id: 't1', title: 'a' }], decorate: (cls) => decorate(cls) }, dialect));
        }
        await insertLinks(db.driver(dialect), ['task:t1>project:p1@1']);
      });

      afterEach(async () => {
        models.clear();
        await db.clear();
        await db.useAuthz('sqlite');
        await dropAncestorTable(db, dialect);
      });

      for (const type of ['task', 'site']) {
        it(`${type}: is an unknown resource, beside a known one too`, async () => {
          const unknown: ResourceRef = { type, id: NUL_ID };
          const known: ResourceRef = { type, id: 't1' };
          expect(await adapter.ancestors(unknown)).to.equal(null);
          expect(await adapter.load(unknown)).to.equal(null);
          const many = await adapter.ancestorsMany([unknown, known]);
          expect([...many.values()][0]).to.equal(null);
          expect([...many.values()][1]).to.deep.equal([known, ...(type === 'task' ? [{ type: 'project', id: 'p1' }] : []), GLOBAL]);
        });

        it(`${type}: can() is false and assert() refuses, under a model that permits every known row`, async () => {
          const domains = await testHost.domains();
          const name = `open-${type}-${dialect}`;
          const permission = `${type}:open`;
          testHost.config().set(['authz', 'domains', name], { permissions: { [permission]: { types: [type] } }, combine: { default: { algorithm: 'deny-overrides', models: ['open'] } } });
          const container = domains.create(name, 'root');
          try {
            testHost.activate(container, name, new StaticModel({ name: 'open', votes: () => ({ permitWhen: TRUE }) }));
            const service = await domains.service(name);
            expect(await service.can(alice, permission, { type, id: 't1' })).to.equal(true);
            expect(await service.can(alice, permission, { type, id: NUL_ID })).to.equal(false);
            const refused = await service.assert(alice, permission, { type, id: NUL_ID }).then(
              () => undefined,
              (err: unknown) => err,
            );
            expect(refused).to.be.instanceOf(AccessDenied);
          } finally {
            await container.dispose();
            testHost.config().unset(['authz', 'domains', name]);
          }
        });
      }

      it('readAncestors() finds no link of it, and those of the other refs', async () => {
        const rows = await readAncestors([
          { type: 'task', id: NUL_ID },
          { type: 'task', id: 't1' },
        ]);
        expect([...rows.keys()]).to.deep.equal(['task:t1']);
      });

      it('makes no negated condition of a query true', async () => {
        const Task = models.get('task')!;
        const answer = (query: PromiseLike<unknown[]>) =>
          Promise.resolve(query).then(
            (rows) => rows.length,
            (err: unknown) => err,
          );
        for (const negated of [Task.query().where('id', '!=', NUL_ID), Task.query().whereNotIn('id', [NUL_ID])]) {
          const got = await runWithPrincipal(SYSTEM, () => answer(negated));
          if (dialect === 'sqlite') expect(got).to.equal(1);
          else expect(got).to.be.instanceOf(DataException);
        }
      });

      it('has no lookup value where the database cannot store it, whatever the column', () => {
        const Task = models.get('task')!;
        const held = dialect === 'sqlite' ? NUL_ID : undefined;
        expect(idLookup(Task, 'id', NUL_ID)).to.equal(held);
        expect(idLookup(Task, 'missing', NUL_ID)).to.equal(held);
        expect(idLookup(Task, 'id', 't1')).to.equal('t1');
      });
    });
  }
});
