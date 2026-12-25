import { useTestApp } from '@spinajs/testing';
import { expect } from 'chai';
import 'mocha';
import { ormApp, registerRelationHydrators } from './misc.js';
import { Orm } from '../src/orm.js';
import { SelectQueryBuilder } from '../src/builders.js';
import { WhereBoolean } from '../src/enums.js';
import { QueryStatement } from '../src/statements.js';
import type { IQueryStatement, IQueryStatementResult } from '../src/statements.js';
import { RawModel } from './mocks/models/RawModel.js';
import '../src/bootstrap.js';
import '@spinajs/log';

/** What an application writes for a condition no builder has: it keeps nothing of the query, so it has no clone(). */
class NearStatement extends QueryStatement {
  constructor(
    public readonly Column: string,
    public readonly Distance: number,
  ) {
    super();
  }

  public build(): IQueryStatementResult {
    return { Statements: [`near(${this.Column}, ?)`], Bindings: [this.Distance] };
  }
}

/** One that builds its own copy, which starts without the marks. */
class RebuiltStatement extends NearStatement {
  public clone(): IQueryStatement {
    return new RebuiltStatement(this.Column, this.Distance);
  }
}

const MARKS = ['Boolean', 'OnJoin', 'Scope', 'RowFilter', 'RelationGroup'] as const;

const marksOf = (s: IQueryStatement) => MARKS.map((name) => s[name]);

function marked<S extends QueryStatement>(statement: S): S {
  statement.Boolean = WhereBoolean.OR;
  statement.OnJoin = true;
  statement.Scope = true;
  statement.RowFilter = true;
  statement.RelationGroup = true;
  return statement;
}

describe('the copy of a statement', () => {
  useTestApp(() => ormApp({ register: registerRelationHydrators, resolve: [Orm] }));

  const query = (): SelectQueryBuilder => {
    const select = RawModel.query();
    if (!(select instanceof SelectQueryBuilder)) throw new Error('not a select builder');
    return select;
  };

  it('has every field and mark of the statement, and is a statement of the same class', () => {
    const statement = marked(new NearStatement('Place', 5));
    statement.TableAlias = 'p';
    statement.IsAggregate = true;

    const copy = statement.clone();

    expect(copy).to.be.instanceOf(NearStatement).and.not.equal(statement);
    expect(copy.build()).to.deep.equal(statement.build());
    expect(marksOf(copy)).to.deep.equal([WhereBoolean.OR, true, true, true, true]);
    expect(copy.TableAlias).to.equal('p');
    expect(copy.IsAggregate).to.equal(true);
  });

  it('does not change the statement when it changes', () => {
    const statement = new NearStatement('Place', 5);

    const copy = statement.clone();
    copy.TableAlias = 'p';
    copy.Boolean = WhereBoolean.OR;

    expect(statement.TableAlias).to.equal('');
    expect(statement.Boolean).to.equal(WhereBoolean.AND);
  });

  it('is not merged into the select the statement was merged into', () => {
    const statement = new NearStatement('Place', 5);
    statement.MergedInto = query();

    expect(statement.clone().MergedInto).to.equal(undefined);
  });

  for (const Statement of [NearStatement, RebuiltStatement]) {
    it(`of a ${Statement.name} keeps its marks when the select is copied`, () => {
      const select = query();
      select.Statements.push(marked(new Statement('Place', 5)));

      const [copy] = select.clone().Statements;

      expect(copy).to.be.instanceOf(Statement);
      expect(marksOf(copy)).to.deep.equal([WhereBoolean.OR, true, true, true, true]);
    });
  }
});
