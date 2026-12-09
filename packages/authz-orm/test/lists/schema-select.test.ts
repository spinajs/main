import * as chai from 'chai';
import 'mocha';

import { AuthzConfigError } from '@spinajs/authz';
import type { ModelBase, OrmDriver, SelectQueryBuilder } from '@spinajs/orm';

import { AccessResource } from '../../src/index.js';
import { TestDb } from '../support/db.js';

const expect = chai.expect;

type Q = SelectQueryBuilder & { accessible(permission: string): Q; unscoped(reason: string): Q };
type M = Omit<typeof ModelBase, 'query'> & { query(): Q };

describe('authz marks on a select compiled into a schema statement', function () {
  this.timeout(60000);
  let db: TestDb;
  let driver: OrmDriver;
  let Task: M;

  before(async () => {
    db = await TestDb.open({ postgres: false });
    Task = (await db.define({ name: 'Task', columns: { flag: 'TEXT' }, decorate: (c) => AccessResource('task')(c) })) as unknown as M;
    const sqlite = db.orm.Connections.get('sqlite');
    if (sqlite === undefined) throw new Error('no sqlite connection');
    driver = sqlite;
  });

  after(async () => {
    await db?.close();
  });

  const view = (body: SelectQueryBuilder) =>
    driver.schema().createView('task_view', (v) => {
      v.as(body);
    });

  it('refuses a view whose body carries .accessible()', () => {
    expect(() => view(Task.query().accessible('task:read')).toDB()).to.throw(AuthzConfigError, 'merged into another query');
  });

  it('refuses a view whose body holds a sub-query that carries .accessible()', () => {
    const body = Task.query().whereIn('id', Task.query().accessible('task:read').select('id'));

    expect(() => view(body).toDB()).to.throw(AuthzConfigError, 'merged into another query');
  });

  it('compiles a view whose body is unmarked or unscoped', () => {
    expect(view(Task.query().whereIn('id', Task.query().unscoped('report view').select('id'))).toDB().expression).to.match(/^CREATE VIEW/);
  });
});
