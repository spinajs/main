import * as chai from 'chai';
import 'mocha';
import { HasMany, ModelBase, OneToManyRelation, SelectQueryBuilder } from '@spinajs/orm';
import type { Relation } from '@spinajs/orm';

import { AccessResource } from '../../src/index.js';
import { TestDb } from '../support/db.js';

const expect = chai.expect;

describe('authz-orm marks the queries it filters by principal', function () {
  this.timeout(60000);
  let db: TestDb;
  let Task: typeof ModelBase & (new () => ModelBase);
  let Project: typeof ModelBase & (new () => ModelBase);

  /** `.withFields()`, `clone()` and `populate()` with a callback are members of the select builder class, not of the interface `query()` returns. */
  const select = (model: typeof ModelBase): SelectQueryBuilder => {
    const query = model.query();
    if (!(query instanceof SelectQueryBuilder)) {
      throw new Error(`${model.name}.query() is not a select builder`);
    }
    return query;
  };

  before(async () => {
    db = await TestDb.open({ postgres: false });
  });

  after(async () => {
    await db?.close();
  });

  beforeEach(async () => {
    Task = await db.define({ name: 'Task', columns: { title: 'TEXT', project_id: 'TEXT' }, decorate: (c) => AccessResource('task')(c) });
    class ProjectTasks extends ModelBase {
      @HasMany(Task, { foreignKey: 'project_id', primaryKey: 'id' })
      public tasks!: Relation<ModelBase, ModelBase>;
    }
    Project = await db.define({ base: ProjectTasks, name: 'Project', columns: { title: 'TEXT' }, decorate: (c) => AccessResource('project')(c) });
  });

  afterEach(async () => {
    await db.clear();
  });

  it('.accessible() marks a select, an update and a delete', () => {
    expect(Task.query().accessible('task:read').Context.principalScopes).to.deep.equal(['authz']);
    expect(Task.update({}).accessible('task:update').Context.principalScopes).to.deep.equal(['authz']);
    expect(Task.destroy().accessible('task:delete').Context.principalScopes).to.deep.equal(['authz']);
  });

  it('.within() marks it', () => {
    expect(Task.query().within({ type: 'project', id: 'p1' }).Context.principalScopes).to.deep.equal(['authz']);
  });

  it('.withAccess() marks it', () => {
    expect(Task.query().withAccess(['task:read', 'task:update']).Context.principalScopes).to.deep.equal(['authz']);
  });

  it('.withFields() marks it', () => {
    expect(select(Task).withFields('task:read').Context.principalScopes).to.deep.equal(['authz']);
  });

  it('marks once however many filters a query has, after a source that marked it first', () => {
    expect(Task.query().accessible('task:read').within({ type: 'project' }).withAccess(['task:update']).Context.principalScopes).to.deep.equal(['authz']);
    expect(Task.query().within({ type: 'project' }).accessible('task:read').Context.principalScopes).to.deep.equal(['authz']);
    expect(select(Task).withAccess(['task:update']).withFields('task:read').Context.principalScopes).to.deep.equal(['authz']);

    const query = Task.query();
    query.Context.principalScopes = ['rules'];

    expect(query.accessible('task:read').Context.principalScopes).to.deep.equal(['rules', 'authz']);
  });

  it('leaves .unscoped() and a plain query unmarked', () => {
    expect(Task.query().unscoped('export').Context.principalScopes).to.equal(undefined);
    expect(Task.query().Context.principalScopes).to.equal(undefined);
  });

  it('a clone of an accessible query is marked', () => {
    expect(select(Task).accessible('task:read').clone().Context.principalScopes).to.deep.equal(['authz']);
  });

  it('a filter in the callback of a to-many populate marks the relation query, whose clones are the populate selects', () => {
    const projects = select(Project).populate('tasks', function () {
      this.accessible('task:read');
    });
    const relation = projects.Relations[0];
    if (!(relation instanceof OneToManyRelation)) {
      throw new Error('tasks is not a to-many relation');
    }

    expect(projects.Context.principalScopes).to.equal(undefined);
    expect(relation.RelationQuery.Context.principalScopes).to.deep.equal(['authz']);
  });
});
