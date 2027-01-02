import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { Connection, Model, ModelBase, SelectQueryBuilder } from '@spinajs/orm';
import { InvalidArgument, InvalidOption } from '@spinajs/exceptions';
import { CanceledException } from '@spinajs/util';
import { FilterableLogicalOperators, IAggregateRequest } from '../src/interfaces.js';
import { IListOptions, IListRequest, readAggregates, readList } from '../src/list.js';
import { bootListFixture, Order } from './list-fixture.js';
import { installFilterStatics } from './filter-statics.js';

type Refusal = Error & { fieldName?: string; cause?: unknown };

const ids = (rows: Record<string, unknown>[]) => rows.map((row) => row.Id);

async function rejectionOf(answer: Promise<unknown>): Promise<Refusal> {
  try {
    await answer;
  } catch (e) {
    return e as Refusal;
  }
  throw new Error('the list answered instead of refusing');
}

const refusal = (request: IListRequest, options: IListOptions) => rejectionOf(readList(Order, request, options));
const aggregateRefusal = (aggregate: IAggregateRequest, options: IListOptions) => rejectionOf(readAggregates(Order, { aggregate }, options));

const ofCustomer2 = (query: SelectQueryBuilder<unknown>) => {
  query.where('CustomerId', 2);
};

describe('readList and readAggregates options: scope, columns, signal', function () {
  this.timeout(15000);

  before(bootListFixture);
  after(() => DI.clearCache());

  describe('scope', () => {
    it('counts, pages and aggregates only the scoped rows', async () => {
      const answer = await readList(Order, { pagination: { limit: 1 } }, { scope: ofCustomer2 });
      expect(ids(answer.rows)).to.deep.equal([3]);
      expect(answer.total).to.equal(2);

      const totals: IAggregateRequest = { measures: [{ name: 'total', fn: 'sum', column: 'Amount' }, { name: 'orders', fn: 'count' }] };
      expect(await readAggregates(Order, { aggregate: totals }, { scope: ofCustomer2 })).to.deep.equal([{ total: 100, orders: 2 }]);
    });

    it('is anded with the request filter', async () => {
      const answer = await readList(Order, { filter: { filters: [{ Column: 'Amount', Operator: 'gt', Value: 50 }] } }, { scope: ofCustomer2 });
      expect(ids(answer.rows)).to.deep.equal([4]);
      expect(answer.total).to.equal(1);
    });

    it('cannot be widened by an or filter', async () => {
      const answer = await readList(
        Order,
        {
          filter: {
            op: FilterableLogicalOperators.Or,
            filters: [
              { Column: 'Status', Operator: 'eq', Value: 'paid' },
              { Column: 'Amount', Operator: 'gt', Value: 0 },
            ],
          },
        },
        { scope: ofCustomer2 },
      );
      expect(ids(answer.rows)).to.deep.equal([3, 4]);
      expect(answer.total).to.equal(2);
    });

    it('stays one condition when it ors conditions of its own', async () => {
      const answer = await readList(
        Order,
        { filter: { filters: [{ Column: 'Status', Operator: 'eq', Value: 'paid' }] } },
        {
          scope: (query) => {
            query.where('CustomerId', 1).orWhere('CustomerId', 3);
          },
        },
      );
      expect(ids(answer.rows)).to.deep.equal([2, 5]);
      expect(answer.total).to.equal(2);
    });

    it('runs once per statement, on a builder of the model', async () => {
      const seen: unknown[] = [];
      await readList(
        Order,
        {},
        {
          scope: (query) => {
            seen.push(query.Model);
          },
        },
      );
      expect(seen).to.deep.equal([Order, Order]);
    });

    it('takes a scope that returns the builder, which is thenable too', async () => {
      const answer = await readList(Order, {}, { scope: (query) => query.where('CustomerId', 2) });
      expect(ids(answer.rows)).to.deep.equal([3, 4]);
    });

    it('refuses an async scope before any statement runs', async () => {
      const prototype: { selectCount: (this: unknown, ...args: [column?: string, as?: string]) => Promise<number> } = SelectQueryBuilder.prototype;
      const selectCount = prototype.selectCount;
      let counted = false;
      prototype.selectCount = function (this: unknown, ...args: [column?: string, as?: string]) {
        counted = true;
        return selectCount.apply(this, args);
      };

      try {
        const error = await refusal({}, { scope: async (query) => ofCustomer2(query) });
        expect(error).to.be.instanceOf(InvalidOption);
        expect(error.message).to.contain('scope');
        expect(counted).to.equal(false);
      } finally {
        prototype.selectCount = selectCount;
      }
    });
  });

  describe('columns', () => {
    const projection: IListOptions = { columns: ['Status'] };

    it('answers only the listed columns and the primary key', async () => {
      const answer = await readList(Order, { pagination: { limit: 2 } }, projection);
      expect(answer.rows).to.deep.equal([
        { Id: 1, Status: 'open' },
        { Id: 2, Status: 'paid' },
      ]);
    });

    it('filters and sorts by a listed column and by the primary key', async () => {
      const answer = await readList(
        Order,
        { filter: { filters: [{ Column: 'Id', Operator: 'in', Value: [1, 2, 3] }] }, sorting: { by: [{ column: 'Status', order: 'DESC' }] } },
        projection,
      );
      expect(ids(answer.rows)).to.deep.equal([2, 1, 3]);
    });

    it('refuses a filter on a column outside the list, at the top level and inside a group', async () => {
      const top = await refusal({ filter: { filters: [{ Column: 'Amount', Operator: 'gt', Value: 50 }] } }, projection);
      expect(top).to.be.instanceOf(InvalidArgument);
      expect(top.message).to.contain('Amount');

      const nested = await refusal({ filter: { filters: [{ op: FilterableLogicalOperators.Or, filters: [{ Column: 'Note', Operator: 'like', Value: 'urgent' }] }] } }, projection);
      expect(nested).to.be.instanceOf(InvalidArgument);
      expect(nested.message).to.contain('Note');
    });

    it('refuses a sort by a column outside the list', async () => {
      const error = await refusal({ sorting: { by: [{ column: 'Amount' }] } }, projection);
      expect(error).to.be.instanceOf(InvalidArgument);
      expect(error.message).to.contain('Amount');
    });

    it('refuses a group column outside the list', async () => {
      const error = await aggregateRefusal({ groupBy: ['Status'], measures: [{ name: 'n', fn: 'count' }] }, { columns: ['Amount'] });
      expect(error).to.be.instanceOf(InvalidArgument);
      expect(error.message).to.contain('Status');
    });

    it('refuses a measure over a column outside the list, count included', async () => {
      const sum = await aggregateRefusal({ measures: [{ name: 'total', fn: 'sum', column: 'Amount' }] }, projection);
      expect(sum).to.be.instanceOf(InvalidArgument);
      expect(sum.message).to.contain('Amount');

      const count = await aggregateRefusal({ measures: [{ name: 'n', fn: 'count', column: 'Amount' }] }, projection);
      expect(count).to.be.instanceOf(InvalidArgument);
      expect(count.message).to.contain('Amount');
    });

    it('refuses an aggregate order by a column outside the list', async () => {
      const error = await aggregateRefusal({ groupBy: ['Status'], measures: [{ name: 'n', fn: 'count' }], order: [{ column: 'Amount' }] }, projection);
      expect(error).to.be.instanceOf(InvalidArgument);
      expect(error.message).to.contain('Amount');
    });

    it('still counts rows without a column', async () => {
      const rows = await readAggregates(Order, { aggregate: { groupBy: ['Status'], measures: [{ name: 'n', fn: 'count' }], order: [{ column: 'Status' }] } }, projection);
      expect(rows).to.deep.equal([
        { Status: 'open', n: 3 },
        { Status: 'paid', n: 2 },
      ]);
    });

    it('refuses an aggregate filtered by a column outside the list', async () => {
      const filter = { filters: [{ Column: 'Amount', Operator: 'gt' as const, Value: 50 }] };
      const error = await rejectionOf(readAggregates(Order, { filter, aggregate: { measures: [{ name: 'n', fn: 'count' }] } }, projection));
      expect(error).to.be.instanceOf(InvalidArgument);
      expect(error.message).to.contain('Amount');
    });

    it('refuses include together with columns', async () => {
      const error = await refusal({ include: ['Customer'] }, projection);
      expect(error).to.be.instanceOf(InvalidArgument);
      expect(error.fieldName).to.equal('include');
    });

    it('refuses a column the table does not have, as a mistake in the handler', async () => {
      expect(await refusal({}, { columns: ['Secret'] })).to.be.instanceOf(InvalidOption);
    });

    it('refuses a fallbackSort on a column outside the list before any statement runs', async () => {
      const prototype: { selectCount: (this: unknown, ...args: [column?: string, as?: string]) => Promise<number> } = SelectQueryBuilder.prototype;
      const selectCount = prototype.selectCount;
      let counted = false;
      prototype.selectCount = function (this: unknown, ...args: [column?: string, as?: string]) {
        counted = true;
        return selectCount.apply(this, args);
      };

      try {
        const error = await refusal({ sorting: { by: [{ column: 'Amount' }] } }, { ...projection, fallbackSort: { column: 'Amount' } });
        expect(error).to.be.instanceOf(InvalidOption).with.property('message').that.contains('fallbackSort');
        expect(counted).to.equal(false);
      } finally {
        prototype.selectCount = selectCount;
      }
    });
  });

  describe('signal', () => {
    it('rejects with CanceledException carrying the reason when the signal is already aborted', async () => {
      const controller = new AbortController();
      const reason = new Error('client went away');
      controller.abort(reason);

      const options = { signal: controller.signal };
      for (const error of [await refusal({}, options), await aggregateRefusal({ measures: [{ name: 'n', fn: 'count' }] }, options)]) {
        expect(error).to.be.instanceOf(CanceledException);
        expect(error.cause).to.equal(reason);
      }
    });

    it('starts no statement after the signal aborts', async () => {
      const controller = new AbortController();
      const prototype: { selectCount: (this: unknown, ...args: [column?: string, as?: string]) => Promise<number> } = SelectQueryBuilder.prototype;
      const selectCount = prototype.selectCount;
      // Aborts while the count is in flight: only the check before the page can reject.
      prototype.selectCount = async function (this: unknown, ...args: [column?: string, as?: string]) {
        const count = await selectCount.apply(this, args);
        controller.abort();
        return count;
      };

      try {
        expect(await refusal({}, { signal: controller.signal })).to.be.instanceOf(CanceledException);
      } finally {
        prototype.selectCount = selectCount;
      }
    });

    it('answers as usual with a signal that never aborts', async () => {
      const answer = await readList(Order, {}, { signal: new AbortController().signal });
      expect(answer.total).to.equal(5);
    });
  });
});

@Connection('default')
@Model('lq_order')
class UnkeyedOrder extends ModelBase {
  public Id: number;

  public Status: string;
}

describe('readList over a model without a primary key', function () {
  this.timeout(15000);

  before(async () => {
    await bootListFixture();
    installFilterStatics(UnkeyedOrder);
  });
  after(() => DI.clearCache());

  it('refuses a page without options.fallbackSort, and pages with one', async () => {
    let error: unknown;
    try {
      await readList(UnkeyedOrder, {});
    } catch (e) {
      error = e;
    }
    expect(error).to.be.instanceOf(InvalidOption).with.property('message').that.contains('fallbackSort');

    const answer = await readList(UnkeyedOrder, { pagination: { limit: 2 } }, { fallbackSort: { column: 'Id' } });
    expect(ids(answer.rows)).to.deep.equal([1, 2]);
  });
});
