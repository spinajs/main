import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { listRowsSchema } from '../src/dto.js';
import { IAggregateRequest } from '../src/interfaces.js';
import { readAggregates, readList } from '../src/list.js';
import { DEFAULT_PAGE } from '../src/paging.js';
import { bootListFixture, compileSchema, Order } from './list-fixture.js';

const ids = (rows: Record<string, unknown>[]) => rows.map((row) => row.Id);

describe('readList', function () {
  this.timeout(15000);

  before(bootListFixture);
  after(() => DI.clearCache());

  it('answers every row in primary key order and the total when nothing is asked', async () => {
    const answer = await readList(Order);
    expect(ids(answer.rows)).to.deep.equal([1, 2, 3, 4, 5]);
    expect(answer).to.include({ total: 5, offset: 0, limit: DEFAULT_PAGE.limit });
  });

  it('filters, and counts the filtered rows', async () => {
    const answer = await readList(Order, { filter: { filters: [{ Column: 'Status', Operator: 'eq', Value: 'open' }] } });
    expect(ids(answer.rows)).to.deep.equal([1, 3, 4]);
    expect(answer.total).to.equal(3);
  });

  it('sorts by several columns, ties broken by the primary key', async () => {
    const answer = await readList(Order, { sorting: { by: [{ column: 'Status', order: 'DESC' }, { column: 'Amount', order: 'DESC' }] } });
    expect(ids(answer.rows)).to.deep.equal([5, 2, 1, 4, 3]);
  });

  it('pages after sorting; the total is of every matching row', async () => {
    const answer = await readList(Order, { pagination: { limit: 2, page: 1 }, sorting: { by: [{ column: 'Amount', order: 'ASC' }] } });
    expect(ids(answer.rows)).to.deep.equal([1, 2]);
    expect(answer).to.include({ total: 5, offset: 2, limit: 2 });
  });

  it('answers the total alone for a page of no rows', async () => {
    expect(await readList(Order, { pagination: { limit: 0 } })).to.deep.equal({ rows: [], total: 5, offset: 0, limit: 0 });
  });

  it('loads the relations asked for', async () => {
    const answer = await readList(Order, { include: ['Customer'], pagination: { limit: 1 } });
    expect(answer.rows[0].Customer).to.include({ Name: 'acme' });
  });

  it('clamps the page to maxLimit', async () => {
    const answer = await readList(Order, { pagination: { limit: 500 } }, { maxLimit: 2 });
    expect(answer.rows).to.have.length(2);
    expect(answer.limit).to.equal(2);
  });

  it('refuses a sort column outside the model sortable columns', async () => {
    let error: unknown;
    try {
      await readList(Order, { sorting: { by: [{ column: 'Note' }] } });
    } catch (e) {
      error = e;
    }
    expect(error).to.be.instanceOf(InvalidArgument);
  });
});

describe('readAggregates', function () {
  this.timeout(15000);

  before(bootListFixture);
  after(() => DI.clearCache());

  const perStatus: IAggregateRequest = { groupBy: ['Status'], measures: [{ name: 'n', fn: 'count' }], order: [{ column: 'Status' }] };

  it('answers the aggregates as plain rows', async () => {
    expect(await readAggregates(Order, { aggregate: perStatus })).to.deep.equal([
      { Status: 'open', n: 3 },
      { Status: 'paid', n: 2 },
    ]);
  });

  it('takes only the rows the filter keeps', async () => {
    const rows = await readAggregates(Order, {
      filter: { filters: [{ Column: 'Status', Operator: 'eq', Value: 'open' }] },
      aggregate: { measures: [{ name: 'total', fn: 'sum', column: 'Amount' }] },
    });
    expect(rows).to.deep.equal([{ total: 200 }]);
  });

  it('takes only the rows the search matches', async () => {
    expect(await readAggregates(Order, { search: 'urgent', aggregate: perStatus })).to.deep.equal([
      { Status: 'open', n: 1 },
      { Status: 'paid', n: 1 },
    ]);
  });
});

describe('listRowsSchema', () => {
  const row = { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } };

  it('describes an array of the given row', () => {
    const schema = listRowsSchema('test.OrderList', row);
    const validate = compileSchema(schema);
    expect(schema.$id).to.equal('test.OrderList');
    expect(validate([{ id: 1 }])).to.equal(true);
    expect(validate([{ id: 'x' }])).to.equal(false);
    expect(validate({ rows: [{ id: 1 }], total: 1 })).to.equal(false);
  });
});
