import * as chai from 'chai';
import 'mocha';

import { Connection, Model } from '../src/decorators.js';
import { QueryMethod } from '../src/enums.js';
import { ModelBase } from '../src/model.js';
import { forQueries } from '../src/index.js';
import type { IQueryTarget } from '../src/index.js';

const expect = chai.expect;

@Connection('sqlite')
@Model('customer')
class Customer extends ModelBase {}

class VipCustomer extends Customer {}

@Connection('sqlite')
@Model('invoice')
class Invoice extends ModelBase {}

const target = (fields: Partial<IQueryTarget>): IQueryTarget => ({ model: undefined, table: undefined, method: undefined, ...fields });

describe('forQueries', () => {
  it('without fields matches every query, a raw one too', () => {
    const when = forQueries({});

    expect(when(target({ model: Customer, table: 'customer', method: QueryMethod.SELECT }))).to.eq(true);
    expect(when(target({}))).to.eq(true);
  });

  it('models match the listed model and its subclasses only', () => {
    const when = forQueries({ models: [Customer] });

    expect(when(target({ model: Customer }))).to.eq(true);
    expect(when(target({ model: VipCustomer }))).to.eq(true);
    expect(when(target({ model: Invoice }))).to.eq(false);
    expect(when(target({ table: 'customer' }))).to.eq(false);
  });

  it('models take a predicate', () => {
    const when = forQueries({ models: (model) => model.name.endsWith('Customer') });

    expect(when(target({ model: VipCustomer }))).to.eq(true);
    expect(when(target({ model: Invoice }))).to.eq(false);
    expect(when(target({}))).to.eq(false);
  });

  it('tables match the target table without case or schema', () => {
    const when = forQueries({ tables: ['customer'] });

    expect(when(target({ table: 'customer' }))).to.eq(true);
    expect(when(target({ table: 'main.customer' }))).to.eq(true);
    expect(when(target({ table: '"dbo"."Customer"' }))).to.eq(true);
    expect(when(target({ table: 'invoice' }))).to.eq(false);
  });

  it('tables fall back to the table of the model, and match nothing when neither is known', () => {
    const when = forQueries({ tables: ['customer'] });

    expect(when(target({ model: Customer }))).to.eq(true);
    expect(when(target({ model: Invoice }))).to.eq(false);
    expect(when(target({ model: Invoice, table: 'customer' }))).to.eq(true);
    expect(when(target({}))).to.eq(false);
  });

  it('methods match the listed query methods and no raw query', () => {
    const when = forQueries({ methods: [QueryMethod.SELECT, QueryMethod.TRUNCATE] });

    expect(when(target({ method: QueryMethod.SELECT }))).to.eq(true);
    expect(when(target({ method: QueryMethod.TRUNCATE }))).to.eq(true);
    expect(when(target({ method: QueryMethod.INSERT }))).to.eq(false);
    expect(when(target({ method: QueryMethod.SCHEMA }))).to.eq(false);
    expect(when(target({}))).to.eq(false);
  });

  it('all fields must match', () => {
    const when = forQueries({ models: [Customer], methods: [QueryMethod.SELECT] });

    expect(when(target({ model: Customer, method: QueryMethod.SELECT }))).to.eq(true);
    expect(when(target({ model: Customer, method: QueryMethod.DELETE }))).to.eq(false);
    expect(when(target({ model: Invoice, method: QueryMethod.SELECT }))).to.eq(false);
  });

  it('an empty list matches nothing', () => {
    expect(forQueries({ tables: [] })(target({ table: 'customer' }))).to.eq(false);
  });
});
