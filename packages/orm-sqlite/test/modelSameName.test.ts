import { DI } from '@spinajs/di';
import { Model, ModelBase, MODELS, OrmException } from '@spinajs/orm';
import * as chai from 'chai';
import 'mocha';

const expect = chai.expect;

// Each call declares a new class object named Invoice, as two modules of one process would.
function invoiceOn(table: string) {
  @Model(table)
  class Invoice extends ModelBase<Invoice> {}
  return Invoice;
}

function rejection(run: () => unknown): unknown {
  try {
    run();
  } catch (e) {
    return e;
  }
  return undefined;
}

describe('two model classes of one name', () => {
  let registered: Array<ReturnType<typeof invoiceOn>> = [];

  const declare = (table: string) => {
    const model = invoiceOn(table);
    registered.push(model);
    return model;
  };

  afterEach(() => {
    for (const model of registered) DI.unregister(MODELS.key, model);
    registered = [];
  });

  it('refuses the second one on another table, naming both tables', () => {
    declare('billing_invoice');
    const error = rejection(() => declare('shipping_invoice'));

    expect(error).to.be.instanceOf(OrmException);
    expect((error as OrmException).message).to.contain('Invoice').and.to.contain('billing_invoice').and.to.contain('shipping_invoice');
  });

  it('takes a second class of the name on the same table, as a src and a lib copy of one module are', () => {
    declare('billing_invoice');
    expect(rejection(() => declare('billing_invoice'))).to.eq(undefined);
  });

  it('takes the same class decorated again, also with another table', () => {
    const Invoice = declare('billing_invoice');
    const decorateAgain = (table: string) => (Model(table) as (target: typeof Invoice) => void)(Invoice);
    expect(rejection(() => decorateAgain('billing_invoice'))).to.eq(undefined);
    expect(rejection(() => decorateAgain('invoice_archive'))).to.eq(undefined);
  });
});
