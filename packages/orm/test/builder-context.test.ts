import { useTestApp } from '@spinajs/testing';
import * as chai from 'chai';
import 'mocha';
import { ormApp, registerRelationHydrators } from './misc.js';
import { createQuery, DeleteQueryBuilder, InsertQueryBuilder, UpdateQueryBuilder } from '../src/builders.js';
import { Orm } from '../src/orm.js';
import { Model1 } from './mocks/models/Model1.js';
import '../src/bootstrap.js';
import '@spinajs/log';

declare module '../src/builder-context.js' {
  interface BuilderContext {
    testLabel?: string;
    testTags?: { readonly list: readonly string[] };
  }
}

const expect = chai.expect;

describe('The context of a query builder', () => {
  useTestApp(() =>
    ormApp({
      register: (c) => {
        registerRelationHydrators(c);
      },
      resolve: [Orm],
    }),
  );

  it('is an empty object on a new builder', () => {
    expect(Model1.select().Context).to.deep.equal({});
  });

  it('keeps what is written to it, and lists it', () => {
    const query = Model1.select();
    query.Context.testLabel = 'a';

    expect(query.Context.testLabel).to.equal('a');
    expect(Object.keys(query.Context)).to.deep.equal(['testLabel']);
  });

  it('is not shared between builders', () => {
    const first = Model1.select();
    const second = Model1.select();
    first.Context.testLabel = 'a';

    expect(second.Context.testLabel).to.equal(undefined);
    expect(second.Context).to.not.equal(first.Context);
  });

  it('a clone gets its own object with the same members, and the two builders change apart afterwards', () => {
    const tags = { list: ['x'] };
    const source = Model1.select();
    source.Context.testLabel = 'a';
    source.Context.testTags = tags;

    const clone = source.clone();

    expect(clone.Context).to.deep.equal({ testLabel: 'a', testTags: tags });
    expect(clone.Context).to.not.equal(source.Context);
    // One level deep: a member is the same object on both until one of them replaces it.
    expect(clone.Context.testTags).to.equal(tags);

    clone.Context.testLabel = 'b';
    source.Context.testTags = { list: [] };

    expect(source.Context.testLabel).to.equal('a');
    expect(clone.Context.testTags).to.equal(tags);
  });

  it('insert, update and delete builders have it', () => {
    const insert = createQuery(Model1, InsertQueryBuilder).query;
    const update = createQuery(Model1, UpdateQueryBuilder).query;
    const remove = createQuery(Model1, DeleteQueryBuilder).query;

    insert.Context.testLabel = 'i';
    update.Context.testLabel = 'u';
    remove.Context.testLabel = 'd';

    expect([insert.Context.testLabel, update.Context.testLabel, remove.Context.testLabel]).to.deep.equal(['i', 'u', 'd']);
  });
});
