import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { Connection, ExtensionMethodCollision, HasMany, Hidden, MetadataRelation, Model, ModelBase, Primary } from '@spinajs/orm';
import { DataValidator, ValidationFailed } from '@spinajs/validation';
import { DateTime } from 'luxon';
import type { CustomFieldInput } from '../src/definition-input.js';
import { CustomFieldDefinitions } from '../src/definitions.js';
import { CustomFields, registerCustomFields } from '../src/row.js';
import type { CustomFieldsRow } from '../src/row.js';
import { Customer, CustomerMetadata, resetRows, storeValue, storedValues, useCustomFieldsApp } from './fixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

/** Its table is never created, so `dehydrate()` copies the own properties of a row. */
@CustomFields()
@Connection('default')
@Model('cfx_tableless')
export class Tableless extends ModelBase<Tableless> {
  declare customFields: CustomFieldsRow['customFields'];

  @Primary()
  public Id: number;

  @Hidden()
  @HasMany(CustomerMetadata, { foreignKey: 'customer_id' })
  public Metadata: MetadataRelation<CustomerMetadata, Tableless>;
}

const ENTITY = 'cfx_customers';
const choices = ['red', 'blue'].map((value) => ({ value, labels: { en: value } }));
const FIELDS: CustomFieldInput[] = [
  { key: 'color', type: 'enum', labels: { en: 'Color' }, options: { choices } },
  { key: 'rate', type: 'number', labels: { en: 'Rate' } },
  { key: 'due', type: 'date', labels: { en: 'Due' } },
  { key: 'seen', type: 'datetime', labels: { en: 'Seen' } },
  { key: 'tags', type: 'multi-enum', labels: { en: 'Tags' }, options: { choices } },
  { key: 'tier', type: 'string', labels: { en: 'Tier' }, required: true, default: 'basic' },
];

describe('row.customFields()', () => {
  useCustomFieldsApp();

  beforeEach(async () => {
    await resetRows();
    const definitions = await DI.resolve(CustomFieldDefinitions);
    for (const field of FIELDS) await definitions.define(ENTITY, field);
  });

  const loaded = async () => (await Customer.getOrFail(1)).customFields().load();

  it('saves typed values and reads them back after a fresh load', async () => {
    const values = (await Customer.getOrFail(1)).customFields();
    await values.set('color', 'red').set('rate', 4).set('due', '2026-12-19').set('seen', DateTime.fromISO('2026-12-19T10:00:00+02:00')).set('tags', ['red', 'blue']).save();

    const read = await loaded();
    expect(read.get('rate')).to.eq(4);
    expect(read.get('due')).to.be.instanceOf(DateTime);
    expect(read.get('tier')).to.eq('basic');
    expect(read.get('nope')).to.eq(undefined);
    expect(read.toObject()).to.deep.eq({ color: 'red', rate: 4, due: '2026-12-19', seen: '2026-12-19T08:00:00.000Z', tags: ['blue', 'red'], tier: 'basic' });
    expect(await storedValues()).to.deep.eq(['color string', 'due string', 'rate float', 'seen datetime', 'tags string'].map((v) => `customer 1 cf:${v}`));
  });

  it('shows staged values before and after they are saved', async () => {
    const values = await loaded();
    values.stage({ color: 'red', due: DateTime.utc(2026, 12, 19), rate: undefined });
    const shown = { color: 'red', due: '2026-12-19', tier: 'basic' };
    expect(values.toObject()).to.deep.eq(shown);
    await values.save();
    expect(values.Changes.size).to.eq(0);
    expect(values.toObject()).to.deep.eq(shown);
  });

  it('writes the stored row of a key it did not load', async () => {
    await storeValue({ customer_id: 1 }, 'cf:color', 'string', 'red');
    await (await Customer.getOrFail(1)).customFields().set('color', 'blue').save();
    expect((await loaded()).get('color')).to.eq('blue');
    expect(await storedValues()).to.deep.eq(['customer 1 cf:color string']);
  });

  it('refuses an unknown key, a wrong type and a value outside the choices, writing nothing', async () => {
    const values = (await Customer.getOrFail(1)).customFields();
    values.stage({ nope: 1, rate: 'fast', color: 'green', due: DateTime.fromISO('never'), seen: DateTime.utc() });
    const error: unknown = await values.save().catch((e: unknown) => e);
    if (!(error instanceof ValidationFailed)) throw new Error('not refused');
    expect(error.details.map((d) => `${d.field} ${d.rule}`)).to.have.members(['(root) additionalProperties', '/color enum', '/rate type', '/due format']);
    expect(JSON.stringify(error.details)).to.not.include('fast');
    expect(await storedValues()).to.deep.eq([]);
  });

  it('refuses null for a required field and an unknown key, and deletes an optional value', async () => {
    const values = await loaded();
    await values.set('color', 'red').save();
    const error: unknown = await values.stage({ tier: null, nope: null, color: null }).save().catch((e: unknown) => e);
    if (!(error instanceof ValidationFailed)) throw new Error('not refused');
    expect(error.details.map((d) => `${d.field} ${d.rule}`)).to.have.members(['(root) additionalProperties', '/tier type']);
    values.Changes.clear();
    await values.set('color', null).save();
    expect(await storedValues()).to.deep.eq([]);
    expect(values.toObject()).to.deep.eq({ tier: 'basic' });
  });

  it('undoes a removal when a later write fails, and keeps the changes', async () => {
    const customer = await Customer.getOrFail(1);
    const values = await customer.customFields().load();
    await values.set('color', 'red').save();
    customer.Metadata.update = () => Promise.reject(new Error('the next statement failed'));
    await expect(values.set('color', null).set('rate', 1).save()).to.be.rejectedWith(/the next statement failed/);
    expect(await storedValues()).to.deep.eq(['customer 1 cf:color string']);
    expect([...values.Changes]).to.deep.eq([['color', null], ['rate', 1]]);
  });

  it('demands the required fields of an insert', async () => {
    const values = new Customer({ Name: 'dawn' }).customFields();
    await expect(values.set('rate', 1).validate('insert')).to.be.rejectedWith(ValidationFailed);
    await values.set('tier', 'gold').validate('insert');
    expect((await values.load()).toObject()).to.deep.eq({ rate: 1, tier: 'gold' });
  });

  it('leaves other metadata alone, loaded or not', async () => {
    await storeValue({ customer_id: 1 }, '2fa:token', 'string', 'secret');
    const customer = await Customer.getOrFail(1);
    customer.Metadata['newsletter:opt-in'] = true;
    const values = await customer.customFields().load();
    expect(customer.Metadata['newsletter:opt-in']).to.eq(true);
    expect(values.toObject()).to.deep.eq({ tier: 'basic' });
    await values.set('color', 'blue').save();
    expect(await storedValues()).to.deep.eq(['customer 1 2fa:token string', 'customer 1 cf:color string', 'customer 1 newsletter:opt-in boolean']);
  });

  it('keeps a saved value when the metadata loaded before is synchronized', async () => {
    const customer = await Customer.getOrFail(1);
    await customer.Metadata.populate();
    await customer.customFields().set('color', 'blue').save();
    await customer.Metadata.sync();
    expect(await storedValues()).to.deep.eq(['customer 1 cf:color string']);
  });

  it('answers meta once loaded, and never the metadata rows', async () => {
    const customer = await Customer.getOrFail(1);
    customer.customFields();
    expect(customer.dehydrate()).to.not.have.any.keys('meta', '_customFields');
    expect(customer.changeSet()).to.deep.eq([]);
    await customer.customFields().load();
    expect(customer.dehydrate()).to.have.property('meta').that.deep.eq({ tier: 'basic' });
    expect(customer.dehydrateWithRelations()).to.have.property('meta');
    expect(customer.dehydrateWithRelations()).to.not.have.property('Metadata');
    expect(Customer.getModelDescriptor().ResponseSchema).to.have.nested.property('properties.meta.type', 'object');
  });

  it('keeps its state out of a row whose table was missing at the boot', () => {
    const row = new Tableless({ Id: 1 });
    row.customFields();
    expect(Tableless.getModelDescriptor().TableMissing).to.eq(true);
    expect(row.dehydrate()).to.deep.eq({ Id: 1 });
  });

  it('refuses to read a value before load()', async () => {
    const values = (await Customer.getOrFail(1)).customFields();
    expect(() => values.get('color')).to.throw(InvalidOperation, /load\(\)/);
  });
});

describe('services of row.customFields()', () => {
  useCustomFieldsApp();

  it('are resolved on first use, in an application that resolved none of them', async () => {
    await Customer.insert({ Id: 1, Name: 'acme' });
    expect(DI.get(DataValidator)).to.not.be.instanceOf(DataValidator);
    expect((await (await Customer.getOrFail(1)).customFields().load()).toObject()).to.deep.eq({});
    expect(await Customer.getOrFail(1).then((c) => c.Container.resolve(CustomFieldDefinitions))).to.eq(await DI.resolve(CustomFieldDefinitions));
  });

  it('compile the schema of unchanged definitions once', async () => {
    const definitions = await DI.resolve(CustomFieldDefinitions);
    await definitions.define(ENTITY, { key: 'rate', type: 'number', labels: { en: 'Rate' } });
    const refused = async () => {
      const error: unknown = await (await Customer.getOrFail(1)).customFields().set('rate', 'fast').save().catch((e: unknown) => e);
      return error instanceof ValidationFailed ? (error.schema as unknown) : undefined;
    };
    const first = await refused();
    expect(first).to.be.an('object');
    expect(await refused()).to.eq(first);
    await definitions.change(ENTITY, 'rate', { options: { min: 1 } });
    expect(await refused()).to.not.eq(first);
  });
});

describe('the customFields member', () => {
  it('is refused on a model that has one of its own', () => {
    class OwnMember extends ModelBase<OwnMember> {
      @Primary()
      public Id: number;

      @HasMany(CustomerMetadata, { foreignKey: 'customer_id' })
      public Metadata: MetadataRelation<CustomerMetadata, OwnMember>;

      public customFields(): string {
        return 'own';
      }
    }
    expect(() => registerCustomFields(OwnMember)).to.throw(ExtensionMethodCollision);
  });
});
