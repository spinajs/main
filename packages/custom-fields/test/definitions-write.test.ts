import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI } from '@spinajs/di';
import { InvalidArgument, ResourceDuplicated, ResourceNotFound } from '@spinajs/exceptions';
import { CustomFieldDefinitions } from '../src/definitions.js';
import { CustomFieldValuesUnreadable } from '../src/errors.js';
import type { CustomFieldInput } from '../src/definition-input.js';
import { Customer, resetRows, storeValue, storedValues, useCustomFieldsApp } from './fixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const ENTITY = 'cfx_customers';
const color: CustomFieldInput = { key: 'color', type: 'string', labels: { en: 'Color' } };
const red = { value: 'red', labels: { en: 'Red' } };

describe('CustomFieldDefinitions writes', () => {
  useCustomFieldsApp();
  let definitions: CustomFieldDefinitions;

  before(async () => {
    definitions = await DI.resolve(CustomFieldDefinitions);
  });

  beforeEach(resetRows);

  describe('define()', () => {
    it('fills the flags and puts the field last', async () => {
      await definitions.define(ENTITY, { ...color, type: 'enum', options: { choices: [red] }, position: 4 });
      const d = await definitions.define(ENTITY, { key: 'rating', type: 'integer', labels: { en: 'Rating' }, sortable: true, default: 3 });
      expect({ position: d.Position, required: d.Required, filterable: d.Filterable, sortable: d.Sortable, default: d.Default }).to.deep.eq({
        position: 5,
        required: false,
        filterable: false,
        sortable: true,
        default: 3,
      });
      expect((await definitions.of(ENTITY)).fields.map((f) => f.Key)).to.deep.eq(['color', 'rating']);
    });

    const refused: [string, Partial<CustomFieldInput>, RegExp][] = [
      ['a key in upper case', { key: 'Color' }, /key/],
      ['no label', { labels: { en: ' ' } }, /label/],
      ['an enum without choices', { type: 'enum' }, /choices/],
      ['a repeated choice', { type: 'enum', options: { choices: [red, red] } }, /unique choices/],
      ['choices on a string', { options: { choices: [red] } }, /takes no choices/],
      ['a sortable text', { type: 'text', sortable: true }, /sortable/],
      ['a searchable integer', { type: 'integer', searchable: true }, /searchable/],
      ['a default of another type', { type: 'integer', default: '5' }, /default/],
      ['a default outside the choices', { type: 'enum', options: { choices: [red] }, default: 'blue' }, /default/],
      ['a length that is no length', { options: { maxLength: -1 } }, /options/],
      ['a minimum above the maximum', { type: 'integer', options: { min: 5, max: 1 } }, /options/],
      ['a minimum length above the default maximum', { options: { minLength: 300 } }, /options/],
    ];
    for (const [name, input, message] of refused) {
      it(`refuses ${name}`, async () => {
        await expect(definitions.define(ENTITY, { ...color, ...input })).to.be.rejectedWith(InvalidArgument, message);
      });
    }

    it('refuses an unknown entity and a key that is taken', async () => {
      await expect(definitions.define('nope', color)).to.be.rejectedWith(ResourceNotFound);
      await definitions.define(ENTITY, color);
      await expect(definitions.define(ENTITY, color)).to.be.rejectedWith(ResourceDuplicated);
    });
  });

  describe('change()', () => {
    it('keeps what the change leaves out', async () => {
      await definitions.define(ENTITY, { ...color, default: 'red', searchable: true });
      await definitions.change(ENTITY, 'color', { required: true, default: null });
      const d = (await definitions.of(ENTITY)).get('color')!;
      expect({ labels: d.Labels, required: d.Required, default: d.Default, searchable: d.Searchable }).to.deep.eq({ labels: { en: 'Color' }, required: true, default: null, searchable: true });
    });

    it('renames the stored values with the key, also of a deleted and an archived owner', async () => {
      await definitions.define(ENTITY, color);
      await storeValue({ customer_id: 1 }, 'cf:color', 'string', 'red');
      await storeValue({ customer_id: 1 }, 'other', 'string', 'x');
      await storeValue({ customer_id: 2 }, 'cf:color', 'string', 'blue');
      await storeValue({ customer_id: 3 }, 'cf:color', 'string', 'green');
      await (await Customer.getOrFail(2)).destroy();
      await (await Customer.getOrFail(3)).archive();
      await definitions.change(ENTITY, 'color', { key: 'shade' });
      expect(await storedValues()).to.deep.eq(['customer 1 cf:shade string', 'customer 1 other string', 'customer 2 cf:shade string', 'customer 3 cf:shade string']);
      expect((await definitions.of(ENTITY)).fields.map((f) => f.Key)).to.deep.eq(['shade']);
    });

    it('refuses a new key that is taken, and an unknown field', async () => {
      await definitions.define(ENTITY, color);
      await definitions.define(ENTITY, { ...color, key: 'shade' });
      await expect(definitions.change(ENTITY, 'color', { key: 'shade' })).to.be.rejectedWith(ResourceDuplicated);
      await expect(definitions.change(ENTITY, 'nope', { required: true })).to.be.rejectedWith(ResourceNotFound);
    });

    it('keeps the values when the new type can read them', async () => {
      await definitions.define(ENTITY, { key: 'rating', type: 'integer', labels: { en: 'Rating' } });
      await storeValue({ customer_id: 1 }, 'cf:rating', 'number', 4);
      await definitions.change(ENTITY, 'rating', { type: 'number' });
      expect(await storedValues()).to.deep.eq(['customer 1 cf:rating float']);
    });

    it('drops the choices of an enum that becomes a string', async () => {
      await definitions.define(ENTITY, { ...color, type: 'enum', options: { choices: [red] } });
      expect((await definitions.change(ENTITY, 'color', { type: 'string' })).Options).to.deep.eq({});
    });

    it('refuses a type that cannot read the values, unless forced to delete them', async () => {
      await definitions.define(ENTITY, color);
      await storeValue({ customer_id: 1 }, 'cf:color', 'string', 'red');
      await expect(definitions.change(ENTITY, 'color', { type: 'boolean' })).to.be.rejectedWith(CustomFieldValuesUnreadable, /1 stored value/);
      expect((await definitions.of(ENTITY)).get('color')?.Type).to.eq('string');
      await definitions.change(ENTITY, 'color', { type: 'boolean' }, { force: true });
      expect(await storedValues()).to.deep.eq([]);
    });
  });

  it('remove() deletes the field and its stored values', async () => {
    await definitions.define(ENTITY, color);
    await storeValue({ customer_id: 2 }, 'cf:color', 'string', 'red');
    await storeValue({ customer_id: 2 }, 'other', 'string', 'x');
    await definitions.remove(ENTITY, 'color');
    expect(await storedValues()).to.deep.eq(['customer 2 other string']);
    expect((await definitions.of(ENTITY)).fields).to.deep.eq([]);
    await expect(definitions.remove(ENTITY, 'color')).to.be.rejectedWith(ResourceNotFound);
  });
});
