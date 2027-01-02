import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { CodedHttpException, InvalidArgument } from '@spinajs/exceptions';
import { QueryBuilder, QueryMiddleware, SortOrder } from '@spinajs/orm';
import { DateTime } from 'luxon';
import { exportColumnsOf, readList, streamList } from '../src/list.js';
import type { IListOptions, IListRequest } from '../src/list.js';
import { req } from './common.js';
import { tenant } from './controllers/ListReplies.js';
import { bootListFixture, Leg, Order, Shipment, SHIPMENTS } from './list-fixture.js';
import { startListServer, stopListServer } from './list-server.js';

const json = (value: unknown) => encodeURIComponent(JSON.stringify(value));
const get = (path: string, accept = 'application/json') => req().get(`replies/${path}`).set('Accept', accept).buffer(true);
const linesOf = (text: string) => text.trim().split(/\r?\n/);

/** Records the tenant each select runs under, as a middleware that scopes statements reads it. */
class TenantProbe extends QueryMiddleware {
  public static Seen: (string | undefined)[] = [];

  public async beforeQueryExecution(_query: QueryBuilder): Promise<void> {
    await Promise.resolve();
    TenantProbe.Seen.push(tenant.getStore());
  }
}

/** The ORDER BY of each select that has one. */
class OrderProbe extends QueryMiddleware {
  public static Seen: string[] = [];

  public async beforeQueryExecution(query: QueryBuilder): Promise<void> {
    const sql = [query.toDB()].flat().map((statement) => statement.expression).join(';');
    const order = /ORDER BY (.+?)(?: LIMIT| OFFSET|$)/i.exec(sql)?.[1];
    if (order) OrderProbe.Seen.push(order.replace(/[`"]/g, ''));
    return Promise.resolve();
  }
}

describe('listReply', function () {
  this.timeout(30000);

  before(() => {
    DI.register(TenantProbe).as(QueryMiddleware);
    return startListServer();
  });
  after(async () => {
    DI.unregister(QueryMiddleware, TenantProbe);
    await stopListServer();
  });

  it('answers one page as an array, with the paging data in headers', async () => {
    const res = await get(`orders?pagination=${json({ limit: 2, page: 1 })}`);
    expect(res).to.have.status(200);
    expect((res.body as Order[]).map((row) => row.Id)).to.deep.equal([3, 4]);
    expect([res.get('x-total-count'), res.get('content-range')]).to.deep.equal(['5', 'items 2-3/5']);
  });

  it('links to pages the route can read, with the rest of the request kept', async () => {
    const first = await get(`orders?pagination=${json({ limit: 1 })}&search=urgent`);
    const next = /<\/replies\/([^>]+)>; rel="next"/.exec(first.get('link'))?.[1];
    const second = await get(next!);
    expect((second.body as Order[]).map((row) => row.Id)).to.deep.equal([5]);
    expect(second.get('content-range')).to.equal('items 1-1/2');
  });

  it('takes other links, or none', async () => {
    expect((await get('links?own=true')).get('link')).to.contain('</replies/links?own=true&offset=2&limit=2>; rel="next"');
    expect((await get('links?own=false')).get('link')).to.equal(undefined);
  });

  it('exports every matching row in the order of the list, whatever the page', async () => {
    const sorting = json({ by: [{ column: 'Amount', order: 'DESC' }] });
    const res = await get(`orders?search=urgent&sorting=${sorting}&pagination=${json({ limit: 1 })}`, 'text/csv');
    expect(res).to.have.status(200);
    expect(res.get('content-disposition')).to.equal('attachment; filename="orders.csv"');
    expect(linesOf(res.text)).to.deep.equal(['"Id","CustomerId","Status","Amount","Note"', '5,3,"paid",500,"urgent"', '1,1,"open",100,"urgent delivery"']);
  });

  it('applies the filter to the export', async () => {
    const res = await get(`orders?filter=${json({ filters: [{ Column: 'Amount', Operator: 'lt', Value: 100 }] })}`, 'text/csv');
    expect(linesOf(res.text).slice(1)).to.deep.equal(['3,2,"open",40,""', '4,2,"open",60,"call first"']);
  });

  for (const accept of ['text/csv', 'text/csv, application/json;q=0.5']) {
    it(`refuses more rows than the cap with a 400 for Accept: ${accept}`, async () => {
      const res = await get('orders', accept);
      expect([res.status, res.type, res.get('content-disposition')]).to.deep.equal([400, 'application/problem+json', undefined]);
      const problem = JSON.parse(res.text) as Record<string, unknown>;
      expect(problem).to.include({ status: 400, code: 'export.too-many-rows' });
      expect(problem.detail).to.match(/5 rows.* 4 allowed/);
      expect(problem.details).to.deep.equal({ total: 5, maxRows: 4 });
    });
  }

  it('runs the count and every batch in the async context of the handler', async () => {
    TenantProbe.Seen = [];
    const res = await get('shipments?name=acme', 'text/csv');
    expect(linesOf(res.text)).to.have.length(SHIPMENTS + 1);
    expect(TenantProbe.Seen).to.deep.equal(['acme', 'acme', 'acme']);
  });

  it('names the file after the model, and writes dates as the JSON list does', async () => {
    const res = await get('shipments?name=acme', 'text/csv');
    expect(res.get('content-disposition')).to.equal('attachment; filename="Shipment.csv"');
    expect(linesOf(res.text).slice(0, 3)).to.deep.equal(['"Id","Code","SentAt"', '1,,"2026-11-15T10:30:00.000Z"', '2,"c2","2026-11-15T10:30:00.000Z"']);
    expect((await readList(Shipment)).rows[0].SentAt).to.equal('2026-11-15T10:30:00.000Z');
  });

  it('leaves the cells of a field empty that a middleware removes from the rows, a date too', async () => {
    const res = await get('limited', 'text/csv');
    expect(linesOf(res.text).slice(0, 3)).to.deep.equal(['"Id","Code","SentAt"', '1,,', '2,"c2",']);
  });
});

describe('streamList', function () {
  this.timeout(15000);

  before(() => {
    DI.register(OrderProbe).as(QueryMiddleware);
    return bootListFixture();
  });
  after(() => {
    DI.unregister(QueryMiddleware, OrderProbe);
    DI.clearCache();
  });
  beforeEach(() => {
    OrderProbe.Seen = [];
  });

  const read = async (model: typeof Order | typeof Shipment | typeof Leg, request: IListRequest = {}, options: Partial<IListOptions & { maxRows: number }> = {}) => {
    const rows: Record<string, unknown>[] = [];
    for await (const row of await streamList(model, request, { maxRows: 1000, ...options })) rows.push(row);
    return rows;
  };

  it('reads each row once over several batches, sorted by a nullable column', async () => {
    const ids = (await read(Shipment, { sorting: { by: [{ column: 'Code', order: SortOrder.ASC }] } })).map((row) => row.Id);
    expect(ids).to.have.length(SHIPMENTS);
    expect(new Set(ids).size).to.equal(SHIPMENTS);
    // null codes first, the key among them
    expect(ids.slice(0, 3)).to.deep.equal([1, 3, 5]);
  });

  it('ends every sort in the whole primary key, so batches and pages over equal values do not overlap', async () => {
    const scope: IListOptions['scope'] = (query) => query.where('Id', '>', 0);
    const ids = (await read(Shipment, {}, { scope, fallbackSort: { column: 'SentAt', order: SortOrder.DESC } })).map((row) => row.Id);
    expect(ids).to.deep.equal(Array.from({ length: SHIPMENTS }, (_, i) => i + 1));
    expect(OrderProbe.Seen).to.deep.equal(['SentAt DESC, Id ASC', 'SentAt DESC, Id ASC']);

    OrderProbe.Seen = [];
    await readList(Shipment, { pagination: { limit: 2 } }, { fallbackSort: { column: 'SentAt', order: SortOrder.DESC } });
    await readList(Leg, { pagination: { limit: 2 } });
    await readList(Leg, { pagination: { limit: 2 }, sorting: { by: [{ column: 'Stop', order: SortOrder.DESC }] } });
    expect(OrderProbe.Seen).to.deep.equal(['SentAt DESC, Id ASC', 'Trip ASC, Stop ASC', 'Stop DESC, Trip ASC']);
  });

  it('exports no hidden column, also when the options name it and a sort uses it', async () => {
    const options = { columns: ['Secret', 'Code'] };
    const rows = await read(Shipment, { sorting: { by: [{ column: 'Secret', order: SortOrder.DESC }] } }, options);
    expect(rows[0]).to.deep.equal({ Id: 99, Code: null });
    expect(exportColumnsOf(Shipment, options).map((column) => column.key)).to.deep.equal(['Id', 'Code']);
    expect(exportColumnsOf(Shipment).map((column) => column.key)).to.deep.equal(['Id', 'Code', 'SentAt']);
  });

  it('hands a renderer dates, not their text', async () => {
    const column = exportColumnsOf(Shipment).find(({ key }) => key === 'SentAt');
    const [row] = await read(Shipment);
    expect(DateTime.isDateTime(column?.value?.(row))).to.equal(true);
    expect(column?.value?.({ SentAt: null })).to.equal(null);
  });

  it('counts and reads the scoped rows only', async () => {
    const scope: IListOptions['scope'] = (query) => query.where('CustomerId', 2);
    expect((await read(Order, {}, { scope, maxRows: 2 })).map((row) => row.Id)).to.deep.equal([3, 4]);
    await expect(read(Order, {}, { scope, maxRows: 1 })).to.be.rejectedWith(CodedHttpException, /2 rows/);
  });

  it('refuses relations, and a filter on a column that is not answered', async () => {
    await expect(read(Order, { include: ['Customer'] })).to.be.rejectedWith(InvalidArgument, /include/);
    await expect(read(Order, { filter: { filters: [{ Column: 'Amount', Operator: 'gt', Value: 1 }] } }, { columns: ['Status'] })).to.be.rejectedWith(InvalidArgument, /Amount/);
  });
});
