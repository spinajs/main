import { DI } from '@spinajs/di';
import { useTestApp } from '@spinajs/testing';
import { expect } from 'chai';
import * as sinon from 'sinon';

import './../src/bootstrap.js';
import { Orm } from '../src/index.js';
import { ServerResponseMapper } from '../src/interfaces.js';
import { FakeServerResponseMapper, ormApp } from './misc.js';
import { ModelWithScopeQueryScope } from './mocks/models/ModelWithScope.js';
import { ModelWithInheritedScope, ModelWithInheritedScopeQueryScope } from './mocks/models/ModelWithInheritedScope.js';

describe('query scopes', () => {
  useTestApp(() => ormApp({ register: (c) => c.register(FakeServerResponseMapper).as(ServerResponseMapper) }));

  beforeEach(() => DI.resolve(Orm));

  afterEach(() => sinon.restore());

  describe('of a scope class that extends another', () => {
    it('are bound to select, update and delete builders, the parent class ones included', () => {
      for (const query of [ModelWithInheritedScope.query(), ModelWithInheritedScope.update({ Bar: 'a' }), ModelWithInheritedScope.destroy()]) {
        const before = query.Statements.length;

        query.whereBarStartsWith('a').whereBarEquals('ab');

        expect(query.Statements.length - before, query.constructor.name).to.eq(2);
      }
    });

    it('take the most derived method, which can call super', () => {
      const parent = sinon.spy(ModelWithScopeQueryScope.prototype, 'whereBarEquals');
      class OverridingScope extends ModelWithInheritedScopeQueryScope {
        public whereBarEquals<This extends ModelWithScopeQueryScope>(this: This, val: string): This {
          super.whereBarEquals(`${val}!`);
          return this;
        }
      }
      sinon.stub(ModelWithInheritedScope, '_queryScopes').value(new OverridingScope());

      const query = ModelWithInheritedScope.query();
      query.whereBarEquals('a');

      expect(parent.calledOnceWithExactly('a!')).to.eq(true);
      expect(parent.firstCall.thisValue).to.eq(query);
    });

    it('add no member of Object', () => {
      const own = Object.keys(ModelWithInheritedScope.query());

      expect(own.filter((name) => name in Object.prototype)).to.deep.eq([]);
    });
  });
});
