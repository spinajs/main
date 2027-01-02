import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { QueryMiddleware, SortOrder, forQueries } from '@spinajs/orm';
import type { IQueryJoin, IWhereBuilder } from '@spinajs/orm';
import { DateTime } from 'luxon';
import { CustomFieldDefinitions } from '../src/definitions.js';
import { CustomFieldDefinition } from '../src/models/CustomFieldDefinition.js';
import type { CustomFieldOperator } from '../src/types.js';
import { Customer, CustomerMetadata, Parcel, Supplier, resetRows, seedFields, storeValue, useCustomFieldsApp } from './fixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const ids = (rows: { Id: number }[]) => rows.map((r) => r.Id);

describe('a query by custom fields before anything resolved CustomFieldDefinitions', () => {
  useCustomFieldsApp();

  it('whereCustomField() works with a definition that was read past the service', async () => {
    await resetRows();
    const flags = { Required: false, Filterable: true, Sortable: false, Searchable: false };
    await new CustomFieldDefinition({ Entity: 'cfx_customers', Key: 'rate', Type: 'number', Labels: { en: 'Rate' }, Position: 1, ...flags }).insert();
    await storeValue({ customer_id: 2 }, 'cf:rate', 'float', 10.5);
    const rate = await CustomFieldDefinition.where({ Key: 'rate' }).firstOrFail();
    expect(ids(await Customer.query().whereCustomField(rate, 'gt', 9))).to.deep.eq([2]);
  });
});

describe('queries by custom fields', () => {
  useCustomFieldsApp();

  let definitions: CustomFieldDefinitions;
  let fields: Record<string, CustomFieldDefinition>;

  before(async () => {
    await resetRows();
    definitions = await DI.resolve(CustomFieldDefinitions);
    fields = await seedFields(definitions);
  });

  const matches = async (key: string, operator: CustomFieldOperator, value?: unknown) => ids(await Customer.query().whereCustomField(fields[key], operator, value).orderBy('Id'));

  describe('whereCustomField()', () => {
    it('compares numbers as numbers', async () => {
      expect(await matches('rate', 'gt', 9.5)).to.deep.eq([2, 3]);
      expect(await matches('rate', 'gt', 0)).to.deep.eq([1, 2, 3]);
      expect(await matches('rate', 'between', [9, 10.5])).to.deep.eq([1, 2]);
      expect(await matches('rate', 'notbetween', [9, 10.5])).to.deep.eq([3]);
      expect(await matches('rate', 'in', [100, 9])).to.deep.eq([1, 3]);
      expect(await matches('level', 'nin', [2])).to.deep.eq([1, 3]);
    });

    it('compares dates and datetimes in order', async () => {
      expect(await matches('due', 'lt', '2026-12-31')).to.deep.eq([1]);
      expect(await matches('due', 'eq', DateTime.fromISO('2026-12-31T23:00:00+10:00', { setZone: true }))).to.deep.eq([3]);
      expect(await matches('seen', 'gte', '2026-12-19T12:00:00+02:00')).to.deep.eq([2]);
      // Without an offset a text is UTC, as in a datetime column.
      expect(await matches('seen', 'eq', '2026-12-19T10:00:00')).to.deep.eq([2]);
      expect(await matches('seen', 'eq', DateTime.fromISO('2026-12-19T09:00:00+01:00'))).to.deep.eq([1]);
    });

    it('compares texts, choices and booleans', async () => {
      expect(await matches('title', 'eq', 'beta')).to.deep.eq([2]);
      expect(await matches('title', 'like', '0%')).to.deep.eq([1]);
      expect(await matches('title', 'e-like', 'alpha')).to.deep.eq([1, 3]);
      expect(await matches('title', 'b-like', 'bet')).to.deep.eq([3]);
      expect(await matches('title', 'nlike', 'bet')).to.deep.eq([1]);
      expect(await matches('color', 'neq', 'red')).to.deep.eq([2]);
      expect(await matches('active', 'eq', false)).to.deep.eq([2]);
    });

    it('matches the choices of a multi-enum', async () => {
      expect(await matches('tags', 'in-set', ['b'])).to.deep.eq([1, 3]);
      expect(await matches('tags', 'in-set', ['a', 'b'])).to.deep.eq([1, 2, 3]);
      expect(await matches('tags', 'nin-set', ['b'])).to.deep.eq([2]);
    });

    it('finds the rows without a value only with isnull', async () => {
      expect(await matches('color', 'isnull')).to.deep.eq([4, 5]);
      expect(await matches('color', 'notnull')).to.deep.eq([1, 2, 3]);
    });

    it('matches no row by an empty list, and each row with a value by its negation', async () => {
      expect(await matches('color', 'in', [])).to.deep.eq([]);
      expect(await matches('color', 'nin', [])).to.deep.eq([1, 2, 3]);
      expect(await matches('tags', 'in-set', [])).to.deep.eq([]);
      expect(await matches('tags', 'nin-set', [])).to.deep.eq([1, 2, 3]);
    });

    const refused: [string, CustomFieldOperator, unknown][] = [
      ['tags', 'gt', 'a'],
      ['tags', 'in-set', 'b'],
      ['tags', 'in-set', [['a', 'b']]],
      ['color', 'eq', 'green'],
      ['color', 'in', ['red', 'green']],
      ['due', 'eq', '2026-02-30'],
      ['due', 'eq', 'tomorrow'],
      ['due', 'lt', DateTime.fromISO('never')],
      ['seen', 'eq', 'now'],
      ['rate', 'eq', '9'],
      ['rate', 'eq', null],
      ['rate', 'eq', undefined],
      ['rate', 'eq', NaN],
      ['rate', 'between', [1]],
      ['rate', 'between', [1, null]],
      ['rate', 'nin', [1, undefined]],
      ['active', 'eq', 'false'],
      ['title', 'like', 1],
    ];
    for (const [key, operator, value] of refused) {
      it(`refuses ${key} ${operator} ${Array.isArray(value) ? JSON.stringify(value) : String(value)}`, () => {
        expect(() => Customer.query().whereCustomField(fields[key], operator, value)).to.throw(InvalidArgument, key);
      });
    }

    it('refuses a field of another model and a model without custom fields', () => {
      expect(() => Supplier.query().whereCustomField(fields.rate, 'gt', 1)).to.throw(InvalidArgument, 'cfx_customers');
      expect(() => CustomerMetadata.query().whereCustomField(fields.rate, 'gt', 1)).to.throw(InvalidArgument, 'CustomerMetadata');
    });

    it('refuses a condition in a query of another model, also in its groups', () => {
      const unset = definitions.condition(fields.rate, 'isnull');
      expect(() => Supplier.query().where(unset)).to.throw(InvalidArgument, 'cfx_suppliers');
      expect(() =>
        Supplier.query().where(function (this: IWhereBuilder<Supplier[]>) {
          this.where('Id', 1).orWhere(unset);
        }),
      ).to.throw(InvalidArgument, 'cfx_suppliers');
    });

    it('takes a condition in an OR and in a group', async () => {
      const rate = definitions.condition(fields.rate, 'gt', 50);
      const color = definitions.condition(fields.color, 'eq', 'blue');
      expect(ids(await Customer.query().where(rate).orWhere(color).orderBy('Id'))).to.deep.eq([2, 3]);
      const grouped = Customer.query()
        .where('Id', '>', 2)
        .where(function (this: IWhereBuilder<Customer[]>) {
          this.where(rate).orWhere(color);
        });
      expect(ids(await grouped)).to.deep.eq([3]);
    });

    it('filters a related model inside whereExist()', async () => {
      const rows = await CustomerMetadata.query()
        .where('Key', 'cf:rate')
        .whereExist('Customer', definitions.condition(fields.color, 'eq', 'red'));
      expect(rows.map((r) => r.customer_id)).to.have.members([1, 3]);
    });

    it('leaves a metadata key alone that differs only in case', async () => {
      await storeValue({ customer_id: 4 }, 'CF:rate', 'float', 11.5);
      expect(await matches('rate', 'gt', 10)).to.deep.eq([2, 3]);
      await CustomerMetadata.destroy().where('Key', 'CF:rate');
    });
  });

  describe('orderByCustomField()', () => {
    it('sorts by a number without repeating rows, those without a value last in DESC', async () => {
      const rows = await Customer.query().orderByCustomField(fields.rate, SortOrder.DESC).order('Id', SortOrder.ASC);
      expect(ids(rows)).to.deep.eq([3, 2, 1, 4, 5]);
      expect(rows.map((r) => r.Name)).to.deep.eq(['cord', 'bolt', 'acme', 'dune', 'echo']);
      expect(Object.keys(rows[0].dehydrate())).to.have.members(['Id', 'Name', 'DeletedAt', 'ArchivedAt']);
    });

    it('sorts by two fields, and by a field that the query filters by too', async () => {
      expect(ids(await Customer.query().orderByCustomField(fields.active, SortOrder.DESC).orderByCustomField(fields.rate, SortOrder.DESC).orderBy('Id'))).to.deep.eq([3, 1, 2, 4, 5]);
      expect(ids(await Customer.query().whereCustomField(fields.rate, 'lt', 50).orderByCustomField(fields.rate, SortOrder.DESC))).to.deep.eq([2, 1]);
    });

    it('keeps the first order of a field that is named twice', async () => {
      expect(ids(await Customer.query().orderByCustomField(fields.rate, SortOrder.DESC).orderByCustomField(fields.rate).orderBy('Id'))).to.deep.eq([3, 2, 1, 4, 5]);
    });

    it('keeps deleted and archived rows out, counts once and reads chosen columns', async () => {
      await (await Customer.getOrFail(3)).destroy();
      await (await Customer.getOrFail(2)).archive();
      const sorted = () => Customer.query().whereCustomField(fields.rate, 'gt', 1).orderByCustomField(fields.rate, SortOrder.DESC);
      expect(ids(await sorted())).to.deep.eq([1]);
      const all = () => sorted().withDeleted().withArchived();
      expect(ids(await all())).to.deep.eq([3, 2, 1]);
      expect(await all().selectCount()).to.eq(3);
      expect(await all().clone().take(2).skip(1).select('Name').asRaw()).to.deep.eq([{ Name: 'bolt' }, { Name: 'acme' }]);
    });

    it('sorts by the value that is left when the metadata model keeps the removed ones', async () => {
      const weight = await definitions.define('cfx_parcels', { key: 'weight', type: 'number', labels: { en: 'Weight' }, sortable: true });
      await Parcel.insert([{ Id: 1 }, { Id: 2 }, { Id: 3 }]);
      const store = async (id: number, value: number | null) => (await Parcel.getOrFail(id)).customFields().set('weight', value).save();
      for (const id of [1, 2, 3]) await store(id, id);
      await store(1, null);
      await store(2, null);
      await store(2, 20);
      const sorted = () => Parcel.query().orderByCustomField(weight, SortOrder.DESC).orderBy('Id');
      expect(ids(await sorted())).to.deep.eq([2, 3, 1]);
      expect(await sorted().selectCount()).to.eq(3);
    });

    it('takes the condition that a query middleware adds to the joined values', async () => {
      const joined: unknown[] = [];
      class OnlyOwnValues extends QueryMiddleware {
        public onJoin(join: IQueryJoin): void {
          joined.push(join.model);
          join.on(function () {
            this.where('customer_id', '<', 3);
          });
        }
      }
      DI.register(OnlyOwnValues).as(QueryMiddleware, { when: forQueries({ models: [CustomerMetadata] }) });
      DI.uncache(Array.ofType(QueryMiddleware));
      try {
        // Customer 3 has the highest rate, which the middleware hides from the sort.
        const sorted = Customer.query().withDeleted().withArchived().orderByCustomField(fields.rate, SortOrder.DESC).orderBy('Id');
        expect(ids(await sorted)).to.deep.eq([2, 1, 3, 4, 5]);
        expect(joined).to.deep.eq([CustomerMetadata]);
      } finally {
        DI.unregister(OnlyOwnValues);
        DI.uncache(OnlyOwnValues);
        DI.uncache(Array.ofType(QueryMiddleware));
      }
    });

    it('refuses a field that is not sortable', () => {
      expect(() => Customer.query().orderByCustomField(fields.color)).to.throw(InvalidArgument, 'color');
      expect(() => Customer.query().orderByCustomField(fields.tags)).to.throw(InvalidArgument, 'tags');
    });

    it('refuses a populate() callback, whose query is merged into its parent', () => {
      const query = () =>
        CustomerMetadata.query().populate('Customer', function () {
          this.orderByCustomField(fields.rate);
        });
      expect(query).to.throw(InvalidOperation, 'populate()');
    });
  });
});
