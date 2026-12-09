import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { InvalidArgument } from '@spinajs/exceptions';
import { Orm } from '@spinajs/orm';
import type { IWhereBuilder } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { Lazy } from '@spinajs/util';
import { bootApp } from './support/app.js';
import { Invoice, Memo } from './support/models.js';
import { everywhere, inTenant } from './support/scope.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

interface Row {
  tenant_id: string;
  code: string;
  status: string;
  carrier_id: number;
}

const SEED: Row[] = [];
for (const tenant of ['t1', 't2']) {
  for (const carrier of [1, 2]) {
    for (const status of ['open', 'paid', 'void']) {
      SEED.push({ tenant_id: tenant, code: `${tenant}-${status}-${carrier}`, status, carrier_id: carrier });
    }
  }
}

type Where = IWhereBuilder<unknown>;
const lazy = (fn: (this: Where) => void) => Lazy.oF(fn);
const carrier = (id: number) =>
  lazy(function () {
    this.where('carrier_id', id);
  });

/** A chain of conditions, and the rows it reads as: SQL precedence, a Lazy as one bracketed condition where it is written. */
interface Shape {
  build<Q extends Where>(q: Q): Q;
  reads(row: Row): boolean;
}

const SHAPES: Record<string, Shape> = {
  'a Lazy alone': {
    build: (q) => q.where(carrier(1)),
    reads: (r) => r.carrier_id === 1,
  },
  'a Lazy before an orWhere': {
    build: (q) => q.where('status', 'open').where(carrier(1)).orWhere('status', 'void'),
    reads: (r) => (r.status === 'open' && r.carrier_id === 1) || r.status === 'void',
  },
  'a Lazy after an orWhere': {
    build: (q) => q.where('status', 'paid').orWhere(carrier(1)).where('status', 'open'),
    reads: (r) => r.status === 'paid' || (r.carrier_id === 1 && r.status === 'open'),
  },
  'an OR inside the Lazy': {
    build: (q) =>
      q.where('status', 'open').where(
        lazy(function () {
          this.where('carrier_id', 1).orWhere('carrier_id', 2);
        }),
      ),
    reads: (r) => r.status === 'open' && (r.carrier_id === 1 || r.carrier_id === 2),
  },
  'a Lazy in a group under an OR': {
    build: (q) =>
      q
        .where('status', 'paid')
        .where('carrier_id', 2)
        .orWhere(function (this: Where) {
          this.where('status', 'open').where(carrier(1)).orWhere('status', 'void');
        }),
    reads: (r) => (r.status === 'paid' && r.carrier_id === 2) || (r.status === 'open' && r.carrier_id === 1) || r.status === 'void',
  },
};

const MODES: Record<string, { run: <T>(fn: () => PromiseLike<T>) => Promise<T>; holds: (row: Row) => boolean }> = {
  'across all tenants': { run: everywhere, holds: () => true },
  'in tenant t1': { run: (fn) => inTenant('t1', fn), holds: (r) => r.tenant_id === 't1' },
};

describe('a Lazy condition in an update or a delete changes the rows the chain reads as', function () {
  this.timeout(60_000);
  let app: TestApp;

  before(async () => {
    app = await bootApp();
  });

  after(async () => {
    await app?.dispose();
  });

  beforeEach(async () => {
    await everywhere(async () => {
      await Invoice.destroy().where('Id', '>', 0);
      await Invoice.insert(SEED);
    });
  });

  const rowsNow = () => everywhere(async () => (await Invoice.query()).map((r) => ({ code: r.code, status: r.status })));

  for (const [shapeName, shape] of Object.entries(SHAPES)) {
    for (const [modeName, mode] of Object.entries(MODES)) {
      const expected = SEED.filter((r) => mode.holds(r) && shape.reads(r))
        .map((r) => r.code)
        .sort();

      it(`update, ${shapeName}, ${modeName}`, async () => {
        await mode.run(() => shape.build(Invoice.update({ status: 'X' })));
        expect((await rowsNow()).filter((r) => r.status === 'X').map((r) => r.code).sort()).to.deep.equal(expected);
      });

      it(`delete, ${shapeName}, ${modeName}`, async () => {
        await mode.run(() => shape.build(Invoice.destroy()));
        const left = new Set((await rowsNow()).map((r) => r.code));
        expect(SEED.map((r) => r.code).filter((c) => !left.has(c)).sort()).to.deep.equal(expected);
      });
    }
  }

  it('refuses a Lazy that adds no condition, and changes no row, in an update and a delete in tenant t1', async () => {
    const nothing = lazy(function () {
      /* adds no condition */
    });

    await expect(inTenant('t1', () => Invoice.update({ status: 'X' }).where(nothing))).to.be.rejectedWith(InvalidArgument, 'added no condition');
    await expect(inTenant('t1', () => Invoice.destroy().where(nothing))).to.be.rejectedWith(InvalidArgument, 'added no condition');
    expect((await rowsNow()).map((r) => r.status).sort()).to.deep.equal(SEED.map((r) => r.status).sort());
  });

  it('soft-deletes only the memos of the chain, in tenant t1', async () => {
    const driver = (await app.resolve(Orm)).Connections.get('default')!;
    await everywhere(async () => {
      for (const tenant of ['t1', 't2']) {
        for (const title of ['open-1', 'paid-1', 'void-1', 'open-2', 'paid-2', 'void-2']) {
          await Memo.insert({ tenant_id: tenant, title });
        }
      }
    });

    await inTenant('t1', () =>
      Memo.destroy()
        .where('title', 'like', 'open%')
        .where(
          lazy(function () {
            this.where('title', 'like', '%-1');
          }),
        )
        .orWhere('title', 'like', 'void%'),
    );

    const rows = (await everywhere(async () => await driver.select().from('memo').asRaw<Array<{ tenant_id: string; title: string; DeletedAt: string | null }>>())) ?? [];
    expect(
      rows
        .filter((r) => r.DeletedAt !== null)
        .map((r) => `${r.tenant_id}:${r.title}`)
        .sort(),
    ).to.deep.equal(['t1:open-1', 't1:void-1', 't1:void-2']);
  });
});
