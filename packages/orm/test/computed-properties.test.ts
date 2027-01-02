import { expect } from 'chai';
import 'mocha';
import { Hidden, Primary } from '../src/decorators.js';
import { StandardModelDehydrator } from '../src/dehydrators.js';
import { extractModelDescriptor } from '../src/descriptor.js';
import type { IComputedProperty } from '../src/interfaces.js';
import { ModelBase, updateModelDescriptor } from '../src/model.js';
import { buildModelJsonSchema } from '../src/schema.js';
import { TEST_TABLE_INFO } from './misc.js';

class ComputedModel extends ModelBase {
  @Primary()
  public Id: number;

  public extra?: object | null;
}

const extra: IComputedProperty = {
  schema: { type: 'object', additionalProperties: true },
  dehydrate: (model) => (model instanceof ComputedModel ? model.extra : undefined),
};

function rowWith(value: object | null | undefined): ComputedModel {
  const row = new ComputedModel();
  row.Id = 1;
  row.extra = value;
  return row;
}

// Not decorated with @Model: that registers the class for every other suite of the process.
describe('computed properties of a model', () => {
  const dehydrator = new StandardModelDehydrator();

  before(() => {
    updateModelDescriptor(ComputedModel, (d) => {
      d.Columns = TEST_TABLE_INFO.TestTable1.filter((c) => c.Name === 'Id');
      d.ComputedProperties.set('meta', extra);
    });
  });

  it('are in the request and the response schema and are never required', () => {
    const descriptor = extractModelDescriptor(ComputedModel)!;
    const id = { type: 'integer' };

    expect(buildModelJsonSchema(descriptor)).to.deep.eq({ type: 'object', properties: { Id: id, meta: extra.schema } });
    expect(buildModelJsonSchema(descriptor, 'response')).to.deep.eq({ type: 'object', properties: { Id: id, meta: extra.schema } });
  });

  it('are dehydrated with the columns, and left out when undefined', () => {
    expect(dehydrator.dehydrate(rowWith({ a: 1 }))).to.deep.eq({ Id: 1, meta: { a: 1 } });
    expect(dehydrator.dehydrate(rowWith(undefined))).to.deep.eq({ Id: 1 });
  });

  it('follow omit and skipNull', () => {
    expect(dehydrator.dehydrate(rowWith({ a: 1 }), { omit: ['meta'] })).to.deep.eq({ Id: 1 });
    expect(dehydrator.dehydrate(rowWith(null))).to.deep.eq({ Id: 1, meta: null });
    expect(dehydrator.dehydrate(rowWith(null), { skipNull: true })).to.deep.eq({ Id: 1 });
  });

  it('give way to a column of the same name', () => {
    class OwnColumn extends ComputedModel {}
    updateModelDescriptor(OwnColumn, (d) => d.ComputedProperties.set('Id', { schema: { type: 'null' }, dehydrate: () => 'computed' }));

    const row = new OwnColumn();
    row.Id = 5;
    expect(dehydrator.dehydrate(row)).to.deep.eq({ Id: 5 });
    expect(buildModelJsonSchema(extractModelDescriptor(OwnColumn)!)).to.have.deep.nested.property('properties.Id', { type: 'integer' });
  });

  it('give way to a column that is NULL and skipped', () => {
    class NullColumn extends ComputedModel {
      public Bar: string | null;
    }
    updateModelDescriptor(NullColumn, (d) => {
      d.Columns = TEST_TABLE_INFO.TestTable1.filter((c) => c.Name === 'Id' || c.Name === 'Bar');
      d.ComputedProperties.set('Bar', { schema: { type: 'string' }, dehydrate: () => 'computed' });
    });

    const row = new NullColumn();
    row.Id = 5;
    row.Bar = null;
    expect(dehydrator.dehydrate(row, { skipNull: true })).to.deep.eq({ Id: 5 });
  });

  it('stay out of the response schema when the model hides them', () => {
    class HidesMeta extends ComputedModel {
      @Hidden()
      public meta: object;
    }

    const descriptor = extractModelDescriptor(HidesMeta)!;
    expect(buildModelJsonSchema(descriptor, 'response')).to.have.property('properties').that.has.all.keys('Id');
    expect(buildModelJsonSchema(descriptor)).to.have.property('properties').that.has.all.keys('Id', 'meta');
  });

  it('are inherited by a subclass, which does not write into its base', () => {
    class Derived extends ComputedModel {}
    updateModelDescriptor(Derived, (d) => d.ComputedProperties.set('own', extra));

    expect([...extractModelDescriptor(Derived)!.ComputedProperties.keys()]).to.deep.eq(['meta', 'own']);
    expect([...extractModelDescriptor(ComputedModel)!.ComputedProperties.keys()]).to.deep.eq(['meta']);
  });
});
