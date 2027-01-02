import type { Class } from '@spinajs/di';
import { useTestApp } from '@spinajs/testing';
import { expect } from 'chai';
import 'mocha';
import * as sinon from 'sinon';
import '@spinajs/log';
import '../src/bootstrap.js';
import { DeleteQueryBuilder, InsertQueryBuilder, SelectQueryBuilder, TruncateTableQueryBuilder, UpdateQueryBuilder, createQuery } from '../src/builders.js';
import type { QueryBuilder } from '../src/builders.js';
import { Connection, Ignore, Model, Primary } from '../src/decorators.js';
import { OrmException } from '../src/exceptions.js';
import { ModelBase } from '../src/model.js';
import { Orm } from '../src/orm.js';
import { FakeSqliteDriver, ormApp, registerRelationHydrators } from './misc.js';

@Connection('sqlite')
@Model('cq_document')
class CqDocument extends ModelBase<CqDocument> {
  @Primary()
  public Id: number;
}

/** `@Ignore()` gives it a descriptor, a copy of the one of `CqDocument` with its table. */
class CqDraft extends CqDocument {
  @Ignore()
  public Preview: string;
}

const REFUSED = 'model CqDraft has no @Model() of its own; give it its own @Model(), or query the model it extends';

describe('createQuery() for a class without its own @Model()', () => {
  useTestApp(() =>
    ormApp({
      register: (c) => registerRelationHydrators(c),
      resolve: [Orm],
    }),
  );

  let execute: sinon.SinonStub;

  beforeEach(() => {
    execute = sinon.stub(FakeSqliteDriver.prototype, '_execute_for_test').returns(Promise.resolve([]));
  });

  afterEach(() => sinon.restore());

  it('refuses every builder that carries the model', () => {
    const builders: Array<Class<QueryBuilder>> = [SelectQueryBuilder, InsertQueryBuilder, UpdateQueryBuilder, DeleteQueryBuilder];
    for (const builder of builders) {
      expect(() => createQuery(CqDraft, builder), builder.name).to.throw(OrmException, REFUSED);
    }
  });

  it('refuses the writes of an instance and sends no statement', async () => {
    const draft = new CqDraft();
    draft.Id = 1;
    const error: unknown = await draft.insert().then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(error).to.be.instanceOf(OrmException).with.property('message', REFUSED);
    expect(execute.callCount).to.eq(0);
  });

  it('builds a query without model information for it, and its statics run as the model it extends', () => {
    expect(createQuery(CqDraft, TruncateTableQueryBuilder, false).query.Model).to.eq(undefined);
    expect(CqDraft.query().QueryTarget.model).to.eq(CqDocument);
  });
});
