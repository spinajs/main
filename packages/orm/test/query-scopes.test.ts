import { DI } from '@spinajs/di';
import { useTestApp } from '@spinajs/testing';
import { expect } from 'chai';
import * as sinon from 'sinon';

import './../src/bootstrap.js';
import { Orm } from '../src/index.js';
import { ServerResponseMapper } from '../src/interfaces.js';
import type { ISelectQueryBuilder, IWhereBuilder } from '../src/interfaces.js';
import type { Scoped } from '../src/types.js';
import { FakeServerResponseMapper, ormApp } from './misc.js';
import { ModelWithScope, ModelWithScopeQueryScope } from './mocks/models/ModelWithScope.js';
import { ModelWithInheritedScope, ModelWithInheritedScopeQueryScope } from './mocks/models/ModelWithInheritedScope.js';

type ScopedGroup = IWhereBuilder<ModelWithInheritedScope> & Scoped<ModelWithInheritedScopeQueryScope>;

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

  describe('in a where group', () => {
    type Group = (this: ScopedGroup) => void;

    const viaScope: Group = function () {
      this.whereBarStartsWith('a').whereBarEquals('ab');
    };
    const byHand: Group = function () {
      this.whereStartsWith('Bar', 'a').where('Bar', 'ab');
    };

    const openers: Record<string, (group: Group) => ISelectQueryBuilder<ModelWithInheritedScope[]>> = {
      'Model.where()': (group) => ModelWithInheritedScope.where(group),
      'where()': (group) => ModelWithInheritedScope.query().where(group),
      'orWhere()': (group) => ModelWithInheritedScope.query().where('Id', 1).orWhere(group),
      'andWhere()': (group) => ModelWithInheritedScope.query().andWhere(group),
      'whereNot()': (group) => ModelWithInheritedScope.query().whereNot(group),
      'orWhereNot()': (group) => ModelWithInheritedScope.query().where('Id', 1).orWhereNot(group),
      'whereAny()': (group) => ModelWithInheritedScope.query().whereAny(group, { Id: 1 }),
      'whereAll()': (group) => ModelWithInheritedScope.query().whereAll(group),
      'whereNone()': (group) => ModelWithInheritedScope.query().whereNone(group),
      'when()': (group) => ModelWithInheritedScope.query().when(true, group),
      'selectCondition()': (group) => ModelWithInheritedScope.query().selectCondition('matches', group),
      'a group in a group': (group) =>
        ModelWithInheritedScope.query().where(function () {
          this.where('Id', 1).orWhere(group);
        }),
    };

    for (const [name, open] of Object.entries(openers)) {
      it(`narrow the group of ${name}`, () => {
        expect(open(viaScope).toDB()).to.deep.eq(open(byHand).toDB());
      });
    }

    it('narrow the group of an update and of a delete, not the statement', () => {
      for (const query of [ModelWithInheritedScope.update({ Bar: 'a' }), ModelWithInheritedScope.destroy()]) {
        const before = query.Statements.length;

        query.where(function () {
          this.whereBarEquals('ab').whereBarStartsWith('a');
          expect(this.Statements).to.have.length(2);
        });

        expect(query.Statements.length - before, query.constructor.name).to.eq(1);
      }
    });

    it('are those of the model a relation or another query is on', () => {
      ModelWithScope.query().where(function () {
        expect(this.QueryScopes).to.eq(ModelWithScope._queryScopes);
        expect(this).to.not.have.property('whereBarStartsWith');
      });
    });
  });

  it('are bound to a clone, not to the query it was made of', () => {
    const query = ModelWithInheritedScope.query();
    const before = query.Statements.length;
    const copy = query.clone();

    copy.whereBarEquals('ab').where(function () {
      this.whereBarStartsWith('a');
    });

    expect(copy.Statements.length - before).to.eq(2);
    expect(query.Statements.length).to.eq(before);
  });
});
