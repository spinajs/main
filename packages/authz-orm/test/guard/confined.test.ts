import * as chai from 'chai';
import 'mocha';

import { AuthzConfigError, runWithPrincipal } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { testHost } from '@spinajs/authz-testing';
import { SoftDelete } from '@spinajs/orm';
import type { ModelBase, SelectQueryBuilder } from '@spinajs/orm';

import { AccessResource, GuardConfinement } from '../../src/index.js';
import type { Confinement } from '../../src/index.js';
import { TestDb } from '../support/db.js';

const expect = chai.expect;

const alice: Principal = { type: 'user', id: 'alice', authenticated: true, source: 'test', attributes: {} };
type W = PromiseLike<ModelBase[]> & { first(): Promise<ModelBase | undefined>; where(...a: unknown[]): W; orWhere(...a: unknown[]): W; whereNot(...a: unknown[]): W };
type M = typeof ModelBase & { query(): W; where(...a: unknown[]): W };

/** Stands in for tenancy-orm: every select was confined to title = 'a'. */
class TitleConfinement extends GuardConfinement {
  public static answers = true;

  public confinedTo(_query: SelectQueryBuilder): Confinement | undefined {
    return TitleConfinement.answers ? { column: 'title', value: 'a' } : undefined;
  }
}

const failureOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => undefined,
    (e: unknown) => e,
  );

describe('authz-orm guard, a select confined by a middleware ahead of it', function () {
  this.timeout(60000);
  let db: TestDb;
  let Task: M;
  let remove: () => void;

  before(async () => {
    db = await TestDb.open();
    remove = testHost.registerInRoot(GuardConfinement, TitleConfinement);
  });

  after(async () => {
    remove();
    await db?.close();
  });

  beforeEach(async () => {
    TitleConfinement.answers = true;
    // Three rows titled a: a guard that let a wider select through would return more than one.
    Task = await db.define({
      name: 'Task',
      columns: { title: 'TEXT' },
      rows: [
        { id: 't1', title: 'a' },
        { id: 't2', title: 'b' },
        { id: 't3', title: 'a' },
        { id: 't4', title: 'a' },
      ],
      decorate: (c) => AccessResource('task')(c),
    });
    testHost.config().set(['process', 'env', 'APP_ENV'], 'test');
  });

  afterEach(async () => {
    testHost.config().unset(['process', 'env', 'APP_ENV']);
    await db.clear();
  });

  const as = <T>(fn: () => Promise<T>) => runWithPrincipal(alice, fn);
  const confined = (inner: (this: W) => void): W => Task.where(inner).where('title', 'a');

  it('accepts one group holding a key comparison, followed by the predicate the port names', async () => {
    const row = (await as(
      async () =>
        await confined(function () {
          this.where('id', 't1');
        }).first(),
    )) as unknown as { id: string };
    expect(row.id).to.eq('t1');
  });

  it('refuses anything wider', async () => {
    const attempts: (() => Promise<unknown>)[] = [
      async () =>
        await confined(function () {
          this.where('id', 't1').orWhere('id', 't3');
        }),
      async () =>
        await confined(function () {
          this.where('title', 'a');
        }),
      async () =>
        await Task.where(function (this: W) {
          this.where('id', 't1');
        }).where('title', 'b'),
      async () =>
        await Task.where(function (this: W) {
          this.where('id', 't1');
        }).orWhere('title', 'a'),
      async () =>
        await Task.where(function (this: W) {
          this.where('id', 't1');
        }),
      async () =>
        await confined(function () {
          this.where('id', 't1');
        }).orWhere('id', 't3'),
      async () =>
        await Task.where(function (this: W) {
          this.where('id', 't1');
        }).where('id', 'a'),
      async () =>
        await confined(function () {
          this.where('id', 't1').orWhere(function (this: W) {
            this.where('id', 't3');
          });
        }),
    ];
    for (const [i, attempt] of attempts.entries()) {
      expect(await failureOf(as(attempt)), `attempt ${i}`).to.be.instanceOf(AuthzConfigError);
    }
  });

  it('accepts no group when the port names no predicate', async () => {
    TitleConfinement.answers = false;
    const err = await failureOf(
      as(
        async () =>
          await confined(function () {
            this.where('id', 't1');
          }),
      ),
    );
    expect(err).to.be.instanceOf(AuthzConfigError);
  });

  it('refuses a negated group followed by the predicate', async () => {
    // Unguarded, NOT (id = 't1') AND title = 'a' reads t3 and t4.
    const outcome = await as(
      async () =>
        await Task.query()
          .whereNot(function () {
            this.where('id', 't1');
          })
          .where('title', 'a'),
    ).then(
      (rows) => (rows as unknown as { id: string }[]).map((r) => r.id).sort(),
      (e: unknown) => e,
    );
    expect(outcome).to.be.instanceOf(AuthzConfigError);
  });

  it('keeps the soft-delete scope out of the count, and refuses an OR inside the group', async () => {
    const Note: M = await db.define({
      name: 'Note',
      columns: { title: 'TEXT', deleted_at: 'TEXT' },
      rows: [
        { id: 'n1', title: 'a' },
        { id: 'n2', title: 'a' },
      ],
      decorate: (c, proto) => {
        AccessResource('note')(c);
        (SoftDelete() as PropertyDecorator)(proto, 'deleted_at');
      },
    });
    const row = (await as(
      async () =>
        await Note.where(function (this: W) {
          this.where('id', 'n1');
        })
          .where('title', 'a')
          .first(),
    )) as unknown as { id: string };
    expect(row.id).to.eq('n1');
    const wider = await failureOf(
      as(
        async () =>
          await Note.where(function (this: W) {
            this.where('id', 'n1').orWhere('id', 'n2');
          }).where('title', 'a'),
      ),
    );
    expect(wider).to.be.instanceOf(AuthzConfigError);
  });

  it('refuses the confined load of one key made recursive: it reads the row and every descendant', async () => {
    type RQ = W & { withRecursive(key: string, pk: string): RQ; unscoped(reason: string): RQ };
    const Node = (await db.define({
      name: 'Node',
      columns: { parent_id: 'TEXT', title: 'TEXT' },
      rows: [
        { id: 'n1', parent_id: null, title: 'a' },
        { id: 'n2', parent_id: 'n1', title: 'a' },
        { id: 'n3', parent_id: 'n2', title: 'a' },
      ],
      decorate: (c) => AccessResource('node')(c),
    })) as unknown as { where(inner: (this: W) => void): RQ };
    const load = () =>
      Node.where(function () {
        this.where('id', 'n1');
      }).where('title', 'a') as RQ;
    const ids = async (rows: PromiseLike<ModelBase[]>) => ((await rows) as unknown as { id: string }[]).map((r) => r.id).sort();

    expect(await as(async () => await ids(load()))).to.deep.eq(['n1']);
    const err = await failureOf(as(async () => await ids(load().withRecursive('parent_id', 'id'))));
    expect(err).to.be.instanceOf(AuthzConfigError);
    expect((err as Error).message).to.match(/a recursive select of Node\S* .* runs without \.unscoped\(reason\) or runAs\(SYSTEM\)/);
    const all = await as(async () => await ids(load().withRecursive('parent_id', 'id').unscoped('test: the recursive load reads the descendants')));
    expect(all).to.deep.eq(['n1', 'n2', 'n3']);
  });
});
