import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { SortOrder } from '@spinajs/orm';
import type { ModelBase, WhereFunction } from '@spinajs/orm';
import { ListColumns, ListColumnSource } from '../src/list-columns.js';
import type { IListColumns } from '../src/list-columns.js';
import { readAggregates, readList, streamList } from '../src/list.js';
import { FilterableLogicalOperators, FilterableOperators, IFilterRequest } from '../src/interfaces.js';
import { filterSchemaFor } from '../src/model.js';
import { req } from './common.js';
import { bootListFixture, compileSchema, Customer, idsOf, Order } from './list-fixture.js';
import { startListServer, stopListServer } from './list-server.js';

const amount = (operator: '>=' | '<'): WhereFunction<unknown> =>
  function () {
    this.where('Amount', operator, 200);
  };

/** Registered by the suites below and not with `@Injectable`: every list suite of the package shares this model. */
class BigOrders extends ListColumnSource {
  public static Batches: number[] = [];

  public async columns(model: typeof ModelBase): Promise<IListColumns | undefined> {
    if (model === Customer) {
      return { filters: [], search: (text) => function () { this.where('Name', text); } };
    }
    if (model !== Order) {
      return undefined;
    }
    return {
      filters: [
        {
          column: 'x.big',
          operators: ['eq', 'neq'],
          query: (operator: FilterableOperators, value: unknown) => {
            if (typeof value !== 'boolean') {
              throw new InvalidArgument('x.big takes true or false', 'x.big');
            }
            return amount((operator === 'eq') === value ? '>=' : '<');
          },
        },
      ],
      sorts: [
        {
          column: 'x.amountDesc',
          apply: (query, order) => {
            query.order('Amount', order === SortOrder.ASC ? SortOrder.DESC : SortOrder.ASC);
          },
        },
      ],
      expandRows: async (rows) => {
        BigOrders.Batches.push(rows.length);
        for (const row of rows) {
          row.big = Number(row.Amount) >= 200;
        }
      },
      search: (text) => (text === 'Big' ? amount('>=') : function () { this.where(false); }),
    };
  }
}

const big = (value: unknown, operator: FilterableOperators = 'eq') => ({ filters: [{ Column: 'x.big', Operator: operator, Value: value }] });
const ids = (rows: Record<string, unknown>[]) => idsOf(rows as { Id: number }[]);

describe('list column source', function () {
  this.timeout(15000);

  before(() => {
    DI.register(BigOrders).as(ListColumnSource);
    return bootListFixture();
  });
  after(() => {
    DI.unregister(ListColumnSource, BigOrders);
    DI.clearCache();
  });

  it('filters by an added column', async () => {
    const answer = await readList(Order, { filter: big(true) });
    expect(ids(answer.rows)).to.deep.equal([2, 5]);
    expect(answer.total).to.equal(2);
  });

  it('keeps the columns of the model', async () => {
    const filter: IFilterRequest = { filters: [...big(false).filters, { Column: 'Status', Operator: 'eq', Value: 'open' }, { Column: 'Amount', Operator: 'gt', Value: 50 }] };
    expect(ids((await readList(Order, { filter })).rows)).to.deep.equal([1, 4]);
  });

  it('applies an added filter and search to the aggregates', async () => {
    const aggregate = { measures: [{ name: 'n', fn: 'count' as const }] };
    expect(await readAggregates(Order, { filter: big(true), aggregate })).to.deep.equal([{ n: 2 }]);
    expect(await readAggregates(Order, { search: 'Big', aggregate })).to.deep.equal([{ n: 2 }]);
  });

  it('ORs an added search with the searchable columns, in one group', async () => {
    expect(ids((await readList(Order, { search: ' Big ' })).rows)).to.deep.equal([2, 5]);
    expect(ids((await readList(Order, { search: 'urgent' })).rows)).to.deep.equal([1, 5]);
    expect(ids((await readList(Order, { search: 'Big' }, { scope: (query) => query.where('CustomerId', 3) })).rows)).to.deep.equal([5]);
  });

  it('searches a model without searchable columns', async () => {
    expect(ids((await readList(Customer, { search: 'acme' })).rows)).to.deep.equal([1]);
  });

  it('offers no added column and no added search under a projection', async () => {
    await expect(readList(Order, { filter: big(true) }, { columns: ['Status'] })).to.be.rejectedWith(InvalidArgument, /x\.big/);
    expect((await readList(Order, { search: 'Big' }, { columns: ['Status'] })).total).to.equal(0);
    await expect(readList(Customer, { search: 'acme' }, { columns: ['Name'] })).to.be.rejectedWith(InvalidArgument, /no searchable column/);
  });

  it('sorts by an added column, in the requested position', async () => {
    const sorted = async (...by: object[]) => (await readList(Order, { sorting: { by } })).rows.map((row) => row.Id);
    expect(await sorted({ column: 'x.amountDesc', order: 'ASC' })).to.deep.equal([5, 2, 1, 4, 3]);
    expect(await sorted({ column: 'Status', order: 'DESC' }, { column: 'x.amountDesc', order: 'DESC' })).to.deep.equal([2, 5, 3, 4, 1]);
  });

  it('expands the rows of the page once, and no empty page', async () => {
    BigOrders.Batches = [];
    const answer = await readList(Order, { pagination: { limit: 2 } });
    expect(BigOrders.Batches).to.deep.equal([2]);
    expect(answer.rows.map((row) => row.big)).to.deep.equal([false, true]);

    await readList(Order, { pagination: { limit: 2, offset: 10 } });
    await readList(Order, { pagination: { limit: 0 } });
    expect(BigOrders.Batches).to.deep.equal([2]);
  });

  it('filters and sorts an export by the added columns, and expands no row', async () => {
    BigOrders.Batches = [];
    const ids: unknown[] = [];
    for await (const row of await streamList(Order, { filter: big(true), sorting: { by: [{ column: 'x.amountDesc' }] } }, { maxRows: 2 })) ids.push(row.Id);
    expect(ids).to.deep.equal([5, 2]);
    expect(BigOrders.Batches).to.deep.equal([]);
  });

  it('offers no added sort and expands no row under a projection', async () => {
    await expect(readList(Order, { sorting: { by: [{ column: 'x.amountDesc' }] } }, { columns: ['Status'] })).to.be.rejectedWith(InvalidArgument, /x\.amountDesc/);
    expect((await readList(Order, {}, { columns: ['Status'] })).rows[0]).to.not.have.property('big');
  });

  it('lists the added columns after those of the model', async () => {
    const columns = await DI.resolve(ListColumns).filterColumns(Order);
    expect(columns.map((column) => column.column)).to.deep.equal([...Order.filterColumns().map((column) => column.column), 'x.big']);
  });

  it('needs two filter schemas for a model at most, whatever a source adds', () => {
    expect(Order.filterSchema(true)).to.equal(Order.filterSchema(true));
    expect(Order.filterSchema()).to.equal(Order.filterSchema());
    expect(Order.filterSchema()).to.not.equal(Order.filterSchema(true));
  });
});

describe('the open filter schema', () => {
  const added = { Column: 'x.big', Operator: 'eq', Value: true };
  const group = (...filters: object[]) => ({ op: 'or', filters });
  const accepts = (columns: Parameters<typeof filterSchemaFor>[0], depth = 1) => compileSchema(filterSchemaFor(columns, undefined, depth, true));
  const own = [{ column: 'Id', operators: ['eq' as const], value: { type: 'integer' } }];

  it('admits another column at every level of a group, and no deeper group', () => {
    const one = accepts(own);
    expect(one({ filters: [added, group(added, { Column: 'Id', Operator: 'eq', Value: 1 })] })).to.equal(true);
    expect(one({ filters: [group(group(added))] })).to.equal(false);

    const two = accepts(own, 2);
    expect(two({ filters: [group(group(added))] })).to.equal(true);
    expect(two({ filters: [group(group(group(added)))] })).to.equal(false);
    expect(two({ filters: [{ ...added, filters: [group(group(group(added)))] }] })).to.equal(false);
  });

  it('keeps the rules of the declared columns', () => {
    const validate = accepts(own);
    expect(validate({ filters: [{ Column: 'Id', Operator: 'eq', Value: 'x' }] })).to.equal(false);
    expect(validate({ filters: [{ Column: 'Id', Operator: 'gt', Value: 1 }] })).to.equal(false);
    expect(validate({ filters: [{ Column: 'x.big' }] })).to.equal(false);
  });

  it('works for a model without a filterable column', () => {
    expect(accepts([])({ filters: [added] })).to.equal(true);
  });
});

describe('a list without a column source', function () {
  this.timeout(15000);

  before(bootListFixture);
  after(() => DI.clearCache());

  it('has the columns of the model', async () => {
    expect(await DI.resolve(ListColumns).of(Order)).to.deep.equal([]);
    await expect(readList(Order, { filter: big(true) })).to.be.rejectedWith(InvalidArgument, /x\.big/);
  });
});

describe('list column source over HTTP', function () {
  this.timeout(30000);

  before(() => {
    DI.register(BigOrders).as(ListColumnSource);
    return startListServer();
  });
  after(async () => {
    DI.unregister(ListColumnSource, BigOrders);
    await stopListServer();
  });

  const get = (filter: IFilterRequest) =>
    req()
      .get(`lq/filtered?filter=${encodeURIComponent(JSON.stringify(filter))}`)
      .set('Accept', 'application/json');

  it('filters by an added column, also in a group', async () => {
    const response = await get(big(true));
    expect(response).to.have.status(200);
    expect(ids(response.body as Record<string, unknown>[])).to.deep.equal([2, 5]);

    const grouped = await get({ filters: [{ op: FilterableLogicalOperators.Or, filters: [...big(true).filters, { Column: 'Id', Operator: 'eq', Value: 3 }] }] });
    expect(grouped).to.have.status(200);
    expect(ids(grouped.body as Record<string, unknown>[])).to.deep.equal([2, 3, 5]);
  });

  const refused: [string, IFilterRequest][] = [
    ['a value the source refuses', big('yes')],
    ['an operator the added column does not allow', big(true, 'gt')],
    ['an unknown column', { filters: [{ Column: 'x.none', Operator: 'eq', Value: true }] }],
    ['a wrong value of a column of the model', { filters: [{ Column: 'Amount', Operator: 'gt', Value: 'many' }] }],
  ];
  for (const [what, filter] of refused) {
    it(`answers 400 for ${what}`, async () => {
      expect(await get(filter)).to.have.status(400);
    });
  }
});
