import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { CustomFieldDefinition } from '../src/models/CustomFieldDefinition.js';
import { useCustomFieldsApp } from './fixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

function colorOf(entity: string): CustomFieldDefinition {
  return new CustomFieldDefinition({
    Entity: entity,
    Key: 'color',
    Type: 'enum',
    Labels: { en: 'Color' },
    Options: { choices: [{ value: 'red', labels: { en: 'Red' } }] },
    Required: true,
    Default: 'red',
    Filterable: true,
    Sortable: false,
    Searchable: false,
    Position: 1,
  });
}

describe('CustomFieldDefinition', () => {
  useCustomFieldsApp();

  it('reads back what was written', async () => {
    await colorOf('cfx_customers').insert();
    const read = await CustomFieldDefinition.where({ Entity: 'cfx_customers' }).firstOrFail();
    expect({ labels: read.Labels, options: read.Options, default: read.Default, required: read.Required, sortable: read.Sortable, revision: read.Revision }).to.deep.eq({
      labels: { en: 'Color' },
      options: { choices: [{ value: 'red', labels: { en: 'Red' } }] },
      default: 'red',
      required: true,
      sortable: false,
      revision: 1,
    });
  });

  it('refuses a second field with the same key of one entity', async () => {
    await colorOf('orders').insert();
    await expect(colorOf('orders').insert()).to.be.rejectedWith(/UNIQUE/i);
    await colorOf('invoices').insert();
  });
});
