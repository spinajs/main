import * as chai from 'chai';
import 'mocha';

import { AuthzConfigError } from '@spinajs/authz';
import type { ModelBase, SelectQueryBuilder } from '@spinajs/orm';

import { AccessResource, AuthzSelectExtension } from '../../src/index.js';
import type { AccessMarks } from '../../src/marker.js';
import { TestDb } from '../support/db.js';

const expect = chai.expect;

type M = Omit<typeof ModelBase, 'query'> & { query(): SelectQueryBuilder<ModelBase[]> };

describe('access marks in the builder context', function () {
  this.timeout(60000);
  let db: TestDb;
  let Task: M;

  before(async () => {
    db = await TestDb.open({ postgres: false });
  });

  after(async () => {
    await db?.close();
  });

  beforeEach(async () => {
    Task = (await db.define({ name: 'Task', columns: { title: 'TEXT' }, rows: [{ id: 't1', title: 'a' }], decorate: (c) => AccessResource('task')(c) })) as M;
  });

  afterEach(async () => {
    await db.clear();
  });

  it('are Context.authz of the builder they were declared on', () => {
    const marked = Task.query().accessible('task:read', { onNone: 'empty' });

    expect(marked.Context.authz).to.deep.equal({ accessible: 'task:read', onNone: 'empty' });
    expect(Task.query().Context.authz).to.equal(undefined);
  });

  it('are a plain member: nothing hidden is left on the builder', () => {
    const marked = Task.query().unscoped('export');

    expect(Object.keys(marked.Context)).to.include('authz');
    expect(Object.getOwnPropertySymbols(marked).map((s) => s.description)).to.not.include('@spinajs/authz-orm:marks');
  });

  it('follow a clone, and the two builders change apart afterwards', () => {
    const source = Task.query().within({ type: 'task', id: 't1' });
    const clone = source.clone();

    expect(clone.Context.authz).to.deep.equal({ within: [[{ type: 'task', id: 't1' }]] });

    source.unscoped('export');

    expect(clone.Context.authz?.unscoped).to.equal(undefined);
    expect(Task.query().clone().Context.authz).to.equal(undefined);
  });

  it('a filtering mark that reached a merged query past its method is refused at the merge', () => {
    const filtering: AccessMarks[] = [{ accessible: 'task:read' }, { within: [[{ type: 'project', id: 'p1' }]] }, { withAccess: ['task:read'] }, { withFields: 'task:read' }];

    for (const marks of filtering) {
      const source = Task.query();
      source.Context.authz = marks;

      expect(() => new AuthzSelectExtension().onMerge(source)).to.throw(AuthzConfigError, 'merged into another query');
    }
  });

  it('an unmarked query and an unscoped one can be merged', () => {
    const unscoped = Task.query();
    unscoped.Context.authz = { unscoped: 'nightly export' };

    expect(() => new AuthzSelectExtension().onMerge(Task.query())).not.to.throw();
    expect(() => new AuthzSelectExtension().onMerge(unscoped)).not.to.throw();
  });
});
