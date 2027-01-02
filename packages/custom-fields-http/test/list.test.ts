import 'mocha';
import chai, { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { CustomFieldDefinitions } from '@spinajs/custom-fields';
import { InvalidArgument } from '@spinajs/exceptions';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { ListColumns, readAggregates, readList } from '@spinajs/orm-http';
import type { FilterableOperators, IFilterEntry, IListRequest } from '@spinajs/orm-http';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { CONFIG, Customer, Note, seed } from './fixture.js';

chai.use(chaiAsPromised);

const entry = (Column: string, Operator: FilterableOperators, Value?: unknown): IFilterEntry => ({ Column, Operator, Value });
const where = (...of: Parameters<typeof entry>) => ({ filters: [entry(...of)] });
const ids = async (request: IListRequest) => (await readList(Customer, request)).rows.map((row) => row.Id);

describe('custom fields in a list', function () {
  this.timeout(30000);

  let app: TestApp;
  before(async () => {
    app = await createTestApp({ config: CONFIG });
    await migrateTestDatabase(app.container);
    await seed(app);
  });
  after(() => app.dispose());

  it('filters and sorts by custom fields and answers meta in the rows', async () => {
    const answer = await readList(Customer, { filter: where('meta.rate', 'gte', 9), sorting: { by: [{ column: 'meta.rate', order: 'DESC' }] } });
    expect(answer.total).to.eq(3);
    expect(answer.rows).to.deep.eq([
      { Id: 3, Name: 'cord', meta: { rate: 100, due: '2027-01-31', note: 'later' } },
      { Id: 2, Name: 'bolt', meta: { rate: 10.5, due: '2027-01-31', tags: ['b'], secret: 'call' } },
      { Id: 1, Name: 'acme', meta: { rate: 9, due: '2026-12-19', seen: '2026-12-19T10:00:00.000Z', tags: ['a', 'b'], note: 'Call 50% first' } },
    ]);
  });

  it('answers meta as toObject() of a loaded row does, also for a default that is stored in another form', async () => {
    const definitions = await app.resolve(CustomFieldDefinitions);
    const choices = ['a', 'b'].map((value) => ({ value, labels: { en: value } }));
    await definitions.define('cfx_customers', { key: 'opened', type: 'datetime', labels: { en: 'Opened' }, default: '2027-01-31T10:00:00+02:00' });
    await definitions.define('cfx_customers', { key: 'groups', type: 'multi-enum', labels: { en: 'Groups' }, options: { choices }, default: ['b', 'a'] });
    const { rows } = await readList(Customer);
    const loaded = await Promise.all((await Customer.query().orderBy('Id')).map(async (row) => (await row.customFields().load()).toObject()));
    expect(rows.map((row) => row.meta)).to.deep.eq(loaded);
    expect(rows[3].meta).to.deep.eq({ due: '2027-01-31', opened: '2027-01-31T08:00:00.000Z', groups: ['a', 'b'] });
  });

  it('combines a custom field with a column of the model', async () => {
    const filters = [entry('meta.tags', 'in-set', ['b']), entry('Name', 'eq', 'bolt')];
    expect(await ids({ filter: { filters } })).to.deep.eq([2]);
    expect(await ids({ filter: where('meta.due', 'lt', '2027-01-01') })).to.deep.eq([1]);
  });

  it('refuses a field, a sort and a value that the definitions do not allow', async () => {
    await expect(ids({ filter: where('meta.secret', 'eq', 'call') })).to.be.rejectedWith(InvalidArgument, /meta\.secret/);
    await expect(ids({ filter: where('meta.rate', 'like', '9') })).to.be.rejectedWith(InvalidArgument, /like/);
    await expect(ids({ filter: where('meta.rate', 'gte', 'high') })).to.be.rejectedWith(InvalidArgument, /rate/);
    await expect(ids({ sorting: { by: [{ column: 'meta.due' }] } })).to.be.rejectedWith(InvalidArgument, /meta\.due/);
  });

  it('matches the searchable fields next to the searchable columns', async () => {
    expect(await ids({ search: 'call' })).to.deep.eq([1]);
    expect(await ids({ search: '50%' })).to.deep.eq([1]);
    expect(await ids({ search: 'later' })).to.deep.eq([3]);
    expect(await ids({ search: 'DUNE' })).to.deep.eq([4]);
  });

  it('leaves a row without its key as it is', async () => {
    const [columns] = await (await app.resolve(ListColumns)).of(Customer);
    const rows = [{ Name: 'acme' }];
    await columns.expandRows?.(rows);
    expect(rows).to.deep.eq([{ Name: 'acme' }]);
  });

  it('filters the aggregates', async () => {
    const aggregate = { measures: [{ name: 'n', fn: 'count' as const }] };
    expect(await readAggregates(Customer, { filter: where('meta.rate', 'gt', 9), aggregate })).to.deep.eq([{ n: 2 }]);
  });

  it('follows a new definition without a restart', async () => {
    await (await app.resolve(CustomFieldDefinitions)).define('cfx_customers', { key: 'level', type: 'integer', labels: { en: 'Level' }, filterable: true });
    expect((await readList(Customer, { filter: where('meta.level', 'isnull') })).total).to.eq(4);
  });

  it('adds nothing to a model that is not marked', async () => {
    expect((await readList(Note)).rows).to.deep.eq([{ Id: 1, Name: 'plain' }]);
  });
});
