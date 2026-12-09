import { useTestApp } from '@spinajs/testing';
import { expect } from 'chai';
import 'mocha';
import { makeDriver, ormApp, registerRelationHydrators } from './misc.js';
import { Orm, confinesEveryLevel } from '../src/index.js';
import type { IQueryStatement, OrmDriver, SelectQueryBuilder } from '../src/index.js';
import { Model1 } from './mocks/models/Model1.js';
import { ModelArchived } from './mocks/models/ModelArchived.js';
import '../src/bootstrap.js';
import '@spinajs/log';

function lastStatement(query: SelectQueryBuilder): IQueryStatement {
  const statement = query.Statements.at(-1);
  if (statement === undefined) throw new Error('the query holds no statement');
  return statement;
}

describe('confinesEveryLevel', () => {
  useTestApp(() => ormApp({ register: registerRelationHydrators, resolve: [Orm] }));

  // TestTable1 has no DeletedAt column, so a query of Model1 refuses a where on it; a query without a model takes it.
  let driver: OrmDriver;
  const modelless = () => driver.select<unknown>();
  beforeEach(async () => {
    driver = await makeDriver();
  });

  it('keeps a condition marked as a row filter', () => {
    const statement = lastStatement(Model1.query().where('Bar', 'tenant-a'));
    statement.RowFilter = true;

    expect(confinesEveryLevel(statement, Model1)).to.equal(true);
  });

  it('keeps the soft-delete filter on the model DeletedAt column', () => {
    const statement = lastStatement(modelless().whereNull('DeletedAt'));
    statement.Scope = true;

    expect(confinesEveryLevel(statement, Model1)).to.equal(true);
  });

  it('keeps the archive filter createQuery adds', () => {
    const query = ModelArchived.query();
    const added = query.Statements.filter((s) => s.Scope === true);

    expect(added).to.have.length(1);
    expect(confinesEveryLevel(added[0], ModelArchived)).to.equal(true);
  });

  it('drops a where on the DeletedAt column the ORM did not add', () => {
    const statement = lastStatement(modelless().whereNull('DeletedAt'));

    expect(confinesEveryLevel(statement, Model1)).to.equal(false);
  });

  it('drops a scope condition on another column', () => {
    const statement = lastStatement(Model1.query().whereNull('Bar'));
    statement.Scope = true;

    expect(confinesEveryLevel(statement, Model1)).to.equal(false);
  });

  it("drops a caller's where", () => {
    expect(confinesEveryLevel(lastStatement(Model1.query().where('Bar', 'x')), Model1)).to.equal(false);
  });

  it('drops a scope condition when the query has no model', () => {
    const statement = lastStatement(modelless().whereNull('DeletedAt'));
    statement.Scope = true;

    expect(confinesEveryLevel(statement, undefined)).to.equal(false);
  });
});
