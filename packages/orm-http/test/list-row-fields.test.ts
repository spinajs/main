import 'mocha';
import { expect } from 'chai';
import { attachRowFields, redact, rowFieldsOf } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import type { IQueryMiddleware, ModelBase } from '@spinajs/orm';
import { readList, streamList } from '../src/list.js';
import type { IListOptions } from '../src/list.js';
import { bootListFixture, Order, Shipment, SHIPMENTS } from './list-fixture.js';

/** Gives each row its own read set after hydration, as `.withFields()` of `@spinajs/authz-orm` does; that package is no dependency of this one. */
class RowFields implements IQueryMiddleware {
  constructor(private readonly readOf: (model: ModelBase) => string[]) {}

  public afterHydration(models: ModelBase[]): Promise<void> {
    for (const model of models) attachRowFields(model, this.readOf(model));
    return Promise.resolve();
  }
}

const rowFields = (readOf: (model: ModelBase) => string[]): IListOptions['scope'] => (query) => {
  query.attachMiddleware(new RowFields(readOf));
};

/** What `@Access(..., { fields: 'filter-rows' })` sends of the rows. */
const sent = (rows: Record<string, unknown>[]) => redact(rows, { read: ['*'] });

describe('lists keep the field set of each row', function () {
  this.timeout(15000);

  before(bootListFixture);
  after(() => DI.clearCache());

  const paidAmounts = rowFields((model) => (model instanceof Order && model.Status === 'paid' ? ['Id', 'Amount'] : ['Id']));
  const expected = [{ Id: 1 }, { Id: 2, Amount: 250 }, { Id: 3 }, { Id: 4 }, { Id: 5, Amount: 500 }];

  it('readList', async () => {
    expect(sent((await readList(Order, {}, { scope: paidAmounts })).rows)).to.deep.equal(expected);
  });

  it('readList under a projection', async () => {
    expect(sent((await readList(Order, {}, { scope: paidAmounts, columns: ['Status', 'Amount'] })).rows)).to.deep.equal(expected);
  });

  it('readList with included relations', async () => {
    const scope = rowFields((model) => (model instanceof Order && model.Id === 1 ? ['Id', 'Customer.Name'] : ['Id']));
    const { rows } = await readList(Order, { include: ['Customer'], pagination: { limit: 2 } }, { scope });
    expect(sent(rows)).to.deep.equal([{ Id: 1, Customer: { Name: 'acme' } }, { Id: 2 }]);
  });

  it('streamList, in every batch', async () => {
    const scope = rowFields((model) => (model instanceof Shipment && model.Id % 2 === 0 ? ['Id', 'Code'] : ['Id']));
    const rows: Record<string, unknown>[] = [];
    for await (const row of await streamList(Shipment, {}, { scope, maxRows: 1000 })) rows.push(row);
    expect(sent(rows)).to.deep.equal(Array.from({ length: SHIPMENTS }, (_, i) => (i % 2 ? { Id: i + 1, Code: `c${i + 1}` } : { Id: i + 1 })));
  });

  it('a row that may show nothing keeps its empty set', async () => {
    const { rows } = await readList(Order, { pagination: { limit: 1 } }, { scope: rowFields(() => []) });
    expect(sent(rows)).to.deep.equal([{}]);
  });

  it('adds no set to a row whose query gave it none', async () => {
    const { rows } = await readList(Order);
    expect(rows.map(rowFieldsOf)).to.deep.equal([undefined, undefined, undefined, undefined, undefined]);
  });
});
