import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { useTestApp } from '@spinajs/testing';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';
import '../src/bootstrap.js';
import { Connection, HasManyToMany, Model, Primary } from '../src/decorators.js';
import { ModelBase } from '../src/model.js';
import { Orm } from '../src/orm.js';
import { Relation } from '../src/relation-objects.js';
import { ormApp, registerRelationHydrators } from './misc.js';
import { Model5 } from './mocks/models/Model5.js';

@Connection('sqlite')
@Model('jc_link')
class JcLink extends ModelBase<JcLink> {
  @Primary()
  public Id: number;
}

// At load time: the Orm of a suite that ran earlier in this process would register it too.
DI.unregister(JcLink);

@Connection('sqlite')
@Model('TestTable4')
class JcOwner extends ModelBase<JcOwner> {
  @Primary()
  public Id: number;

  @HasManyToMany(JcLink, Model5)
  public Targets: Relation<Model5, JcOwner>;
}

describe('many-to-many populate() of a junction model the Orm did not register', () => {
  useTestApp(() => ormApp({ register: registerRelationHydrators, resolve: [Orm] }));

  it('is refused by the name of the model and the relation', () => {
    expect(() => JcOwner.select().populate('Targets')).to.throw(InvalidOperation, 'junction model JcLink of relation Targets is not registered in the Orm');
  });
});
