import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { Connection, Model, QueryMethod, QueryMiddleware } from '@spinajs/orm';
import type { IQueryTarget, ModelBase } from '@spinajs/orm';
import type { Constructor } from '@spinajs/di';
import { IntlQueryMiddleware } from '../src/index.js';
import { Test } from './models/Test.js';
import { TestRelOneToMany } from './models/TestRelOneToMany.js';
import { Untranslated } from './models/Untranslated.js';
import { Related } from './models/Related.js';

@Connection('default')
@Model('test')
class TranslatedSubclass extends Test {}

const listed = (target: IQueryTarget): boolean => DI.resolve(Array.ofType(QueryMiddleware).for(target)).some((m) => m instanceof IntlQueryMiddleware);
const query = (model: Constructor<ModelBase> | undefined, method: QueryMethod | undefined, table?: string): IQueryTarget => ({ model, table, method });

describe('IntlQueryMiddleware registration', () => {
  it('is listed for selects of a model with a @Translate() column, its subclasses included', () => {
    expect(listed(query(Test, QueryMethod.SELECT, 'test'))).to.eq(true);
    expect(listed(query(TranslatedSubclass, QueryMethod.SELECT, 'test'))).to.eq(true);
    expect(listed(query(TestRelOneToMany, QueryMethod.SELECT, 'test_rel_many'))).to.eq(true);
  });

  it('is listed for selects of a model whose only reason is a relation', () => {
    expect(listed(query(Related, QueryMethod.SELECT, 'test2'))).to.eq(true);
  });

  it('is not listed for a model with neither a @Translate() column nor a relation', () => {
    expect(listed(query(Untranslated, QueryMethod.SELECT, 'owner2'))).to.eq(false);
  });

  it('is not listed for a select without a model', () => {
    expect(listed(query(undefined, QueryMethod.SELECT, 'test'))).to.eq(false);
  });

  it('is not listed for writes, schema builders or raw queries of a translated model', () => {
    for (const method of [QueryMethod.INSERT, QueryMethod.UPDATE, QueryMethod.DELETE, QueryMethod.TRUNCATE, QueryMethod.SCHEMA, undefined]) {
      expect(listed(query(Test, method, 'test')), `method ${String(method)}`).to.eq(false);
    }
  });
});
