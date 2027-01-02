import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { ModelBase, SelectQueryBuilder, extractModelDescriptor } from '@spinajs/orm';
import { Searchable } from '../src/decorators.js';
import { MAX_SEARCH_LENGTH } from '../src/dto.js';
import { FilterableLogicalOperators } from '../src/interfaces.js';
import { readList } from '../src/list.js';
import { req } from './common.js';
import { bootListFixture, Customer, Order } from './list-fixture.js';
import { startListServer, stopListServer } from './list-server.js';

const ids = (rows: Record<string, unknown>[]) => rows.map((row) => row.Id);

describe('readList with a search text', function () {
  this.timeout(15000);

  before(bootListFixture);
  after(() => DI.clearCache());

  it('matches any searchable column, case ignored, and counts the matches', async () => {
    const answer = await readList(Order, { search: 'URGENT' });
    expect(ids(answer.rows)).to.deep.equal([1, 5]);
    expect(answer.total).to.equal(2);

    expect(ids((await readList(Order, { search: 'Paid' })).rows)).to.deep.equal([2, 5]);
  });

  // SQLite's LIKE ignores the case of A to Z without LOWER, so the rows alone do not show it.
  it('lower-cases every searched column in the statement', async () => {
    const queries: SelectQueryBuilder<unknown>[] = [];
    await readList(Order, { search: 'urgent' }, { scope: (query) => void queries.push(query) });
    expect(queries).to.have.length(2);
    for (const query of queries) {
      expect(query.toDB().expression).to.match(/LOWER\(.*Status.*\) LIKE .* OR LOWER\(.*Note.*\) LIKE /);
    }
  });

  it('takes % and _ literally', async () => {
    expect((await readList(Order, { search: '%' })).total).to.equal(0);
    expect((await readList(Order, { search: '_' })).total).to.equal(0);
  });

  it('is ANDed with an or-filter', async () => {
    const answer = await readList(Order, {
      search: 'urgent',
      filter: {
        op: FilterableLogicalOperators.Or,
        filters: [
          { Column: 'Status', Operator: 'eq', Value: 'paid' },
          { Column: 'Amount', Operator: 'gt', Value: 1000 },
        ],
      },
    });
    expect(ids(answer.rows)).to.deep.equal([5]);
  });

  it('is ANDed with the scope', async () => {
    const answer = await readList(Order, { search: 'urgent' }, { scope: (query) => query.where('CustomerId', 3) });
    expect(ids(answer.rows)).to.deep.equal([5]);
  });

  it('is none when blank', async () => {
    expect((await readList(Order, { search: '  ' })).total).to.equal(5);
  });

  it('refuses a text longer than the limit', async () => {
    await expect(readList(Order, { search: 'x'.repeat(MAX_SEARCH_LENGTH + 1) })).to.be.rejectedWith(InvalidArgument, /longer than 200/);
  });

  it('refuses a model without a searchable column', async () => {
    await expect(readList(Customer, { search: 'acme' })).to.be.rejectedWith(InvalidArgument, /no searchable column/);
  });

  it('matches only the answered columns under a projection', async () => {
    expect((await readList(Order, { search: 'urgent' }, { columns: ['Status'] })).total).to.equal(0);
    await expect(readList(Order, { search: 'urgent' }, { columns: ['Amount'] })).to.be.rejectedWith(InvalidArgument, /no searchable column/);
  });
});

describe('@Searchable on a subclass', () => {
  it('leaves the parent list alone', () => {
    class SearchParent extends ModelBase {
      @Searchable()
      public A: string;
    }
    class SearchChild extends SearchParent {
      @Searchable()
      public B: string;
    }

    expect([...(extractModelDescriptor(SearchParent)?.SearchableColumns ?? [])]).to.deep.equal(['A']);
    expect([...(extractModelDescriptor(SearchChild)?.SearchableColumns ?? [])]).to.deep.equal(['A', 'B']);
  });
});

describe('search over HTTP', function () {
  this.timeout(30000);

  before(startListServer);
  after(stopListServer);

  const get = (query: string) => req().get(`lq/search?${query}`).set('Accept', 'application/json');

  it('hands the handler the text', async () => {
    const response = await get('search=URGENT');
    expect(response).to.have.status(200);
    expect(ids(response.body as Record<string, unknown>[])).to.deep.equal([1, 5]);
  });

  it('answers 400 for a repeated value and for a text longer than the limit', async () => {
    expect(await get('search=a&search=b')).to.have.status(400);
    expect(await get(`search=${'x'.repeat(MAX_SEARCH_LENGTH + 1)}`)).to.have.status(400);
  });
});
