import 'mocha';
import { expect } from 'chai';
import { SortOrder } from '@spinajs/orm';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { createTestDatabase } from '@spinajs/testing-orm';
import type { TestDatabase } from '@spinajs/testing-orm';
import { CustomFieldDefinitions } from '../src/definitions.js';
import type { CustomFieldDefinition } from '../src/models/CustomFieldDefinition.js';
import { Customer, resetRows, seedFields } from './fixture.js';

const ids = (rows: Customer[]) => rows.map((r) => r.Id);

describe('queries by custom fields on PostgreSQL', function () {
  this.timeout(60000);

  let db: TestDatabase;
  let app: TestApp;
  let fields: Record<string, CustomFieldDefinition>;

  before(async () => {
    db = await createTestDatabase();
    app = await createTestApp({ config: { db: { StrictTableCheck: false, DefaultConnection: 'default', Connections: [db.config] } } });
    await db.migrate(app.container);
    await resetRows();
    fields = await seedFields(await app.resolve(CustomFieldDefinitions));
  });

  after(async () => {
    await app.dispose();
    await db.dispose();
  });

  it('compares numbers, datetimes and choices', async () => {
    const matches = async (...[key, operator, value]: [string, 'gt' | 'between' | 'lt' | 'nin-set' | 'nlike', unknown]) => ids(await Customer.query().whereCustomField(fields[key], operator, value).orderBy('Id'));
    expect(await matches('rate', 'gt', 9.5)).to.deep.eq([2, 3]);
    expect(await matches('rate', 'between', [9, 10.5])).to.deep.eq([1, 2]);
    expect(await matches('seen', 'lt', '2026-12-19T12:00:00+02:00')).to.deep.eq([1, 3]);
    expect(await matches('tags', 'nin-set', ['b'])).to.deep.eq([2]);
    expect(await matches('title', 'nlike', 'bet')).to.deep.eq([1]);
  });

  it('sorts by two fields, those without a value first in DESC', async () => {
    const sorted = () => Customer.query().orderByCustomField(fields.active, SortOrder.ASC).orderByCustomField(fields.rate, SortOrder.DESC).orderBy('Id');
    expect(ids(await sorted())).to.deep.eq([2, 3, 1, 4, 5]);
    expect(await sorted().selectCount()).to.eq(5);
    expect(ids(await Customer.query().orderByCustomField(fields.rate, SortOrder.DESC).orderBy('Id'))).to.deep.eq([4, 5, 3, 2, 1]);
  });
});
