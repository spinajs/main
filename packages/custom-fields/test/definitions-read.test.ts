import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI } from '@spinajs/di';
import { ResourceNotFound } from '@spinajs/exceptions';
import { CustomFieldDefinitions } from '../src/definitions.js';
import { CustomFieldDefinition } from '../src/models/CustomFieldDefinition.js';
import { useCustomFieldsApp } from './fixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

function field(entity: string, key: string, position: number): CustomFieldDefinition {
  return new CustomFieldDefinition({ Entity: entity, Key: key, Type: 'string', Labels: { en: key }, Required: false, Filterable: false, Sortable: false, Searchable: false, Position: position });
}

describe('CustomFieldDefinitions.of()', () => {
  useCustomFieldsApp();

  it('lists the fields of one entity by position, then key', async () => {
    await field('cfx_customers', 'c', 2).insert();
    await field('cfx_customers', 'b', 1).insert();
    await field('cfx_customers', 'a', 2).insert();
    await field('orders', 'd', 1).insert();

    const definitions = await DI.resolve(CustomFieldDefinitions);
    const set = await definitions.of('cfx_customers');
    expect(set.fields.map((f) => f.Key)).to.deep.eq(['b', 'a', 'c']);
    expect(set.get('a')?.Position).to.eq(2);
    expect(set.get('d')).to.eq(undefined);
  });

  it('refuses an entity that no model uses', async () => {
    const definitions = await DI.resolve(CustomFieldDefinitions);
    await expect(definitions.of('nope')).to.be.rejectedWith(ResourceNotFound, /nope/);
  });
});
