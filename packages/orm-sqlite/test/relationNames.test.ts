import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { OrmException } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import { bootUow, registerUowConnection, UowClient, UowOrder, UowOrderItem } from './uowFixture.js';

describe('the name of a relation', function () {
  this.timeout(30000);

  before(() => registerUowConnection());

  beforeEach(async () => {
    await bootUow();
    await UowClient.insert({ Name: 'acme' });
    await UowOrder.insert({ Total: 10, client_id: 1 });
    await UowOrder.insert({ Total: 20, client_id: 1 });
    await UowOrderItem.insert({ Sku: 'A', Qty: 1, order_id: 1 });
    await UowOrderItem.insert({ Sku: 'B', Qty: 1, order_id: 2 });
  });

  afterEach(() => DI.clearCache());

  for (const name of ['Order', 'order', ' Order ']) {
    it(`"${name}" is found by populate(), a relation column and getRelationDescriptor()`, async () => {
      expect((await UowOrderItem.query().populate<UowOrder>(name).order('Id')).map((item) => item.Order.Value?.Total)).to.deep.equal([10, 20]);
      expect((await UowOrderItem.where('Sku', 'none').orWhere(`${name}.Total`, 20)).map((item) => item.Sku)).to.deep.equal(['B']);
      expect(UowOrderItem.getRelationDescriptor(name).Name).to.equal('Order');
    });
  }

  it('is exact as a key of a where object, where any other key is a column', () => {
    const conditions: object = { order: { Total: 20 } };

    expect(() => UowOrderItem.query().where(conditions)).to.throw(InvalidArgument, 'column order not exists in model UowOrderItem');
  });

  it('is one relation, however often and however written it is populated', () => {
    const query = UowOrderItem.query().populate<UowOrder>('Order').populate<UowOrder>(' order ');

    expect(query.Relations).to.have.length(1);
  });

  it('a to-many relation is refused in an order with spaces around its name too', () => {
    expect(() => UowOrder.query().order('Items.Sku')).to.throw(InvalidArgument, 'is not a to-one relation');
    expect(() => UowOrder.query().order('Items .Sku')).to.throw(InvalidArgument, 'is not a to-one relation');
  });

  it('an unknown name is refused with the name of the model', () => {
    expect(() => UowOrder.query().populate<UowOrder>('Nope')).to.throw(InvalidArgument, 'Relation Nope not exists in model UowOrder');
    expect(() => UowOrder.getRelationDescriptor('Nope')).to.throw(OrmException, 'Model UowOrder has no relation Nope');
  });
});
