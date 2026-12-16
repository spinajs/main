import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';

import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { NotSupported } from '@spinajs/exceptions';
import { ICompilerOutput, Orm, ReadableDatetimeStatement, SelectQueryBuilder, SqlExpressions } from '@spinajs/orm';

import { ConnectionConf, FakeSqliteDriver } from './fixture.js';
import { SqlReadableDatetimeStatement } from '../src/statements.js';

class FiniteExpressions extends SqlExpressions {
  public readableDatetime(expression: string): string {
    return `finite(${expression})`;
  }
}

describe('readable datetime statement', function () {
  this.timeout(15000);

  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');

    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  function connection() {
    return DI.get(Orm)!.Connections.get('sqlite')!;
  }

  function sqb() {
    return connection().Container.resolve<SelectQueryBuilder>(SelectQueryBuilder, [connection()]);
  }

  const compiled = (query: { toDB(): ICompilerOutput | ICompilerOutput[] }): ICompilerOutput => query.toDB() as ICompilerOutput;

  it('resolves the portable implementation', () => {
    expect(connection().Container.resolve<ReadableDatetimeStatement>(ReadableDatetimeStatement, ['expires_at', undefined])).to.be.instanceOf(SqlReadableDatetimeStatement);
  });

  it("compiles the dialect's expression over the column qualified by its query, also negated in a nested group and in a clone", () => {
    connection().Container.register(FiniteExpressions).as(SqlExpressions);
    const query = sqb()
      .select('*')
      .from('grants', 'g')
      .whereReadableDatetime('expires_at')
      .orWhere(function () {
        this.whereNotNull('expires_at').whereNot(function () {
          this.whereReadableDatetime('expires_at');
        });
      });

    const expected = 'finite(`g`.`expires_at`) OR ( `g`.`expires_at` IS NOT NULL AND NOT ( finite(`g`.`expires_at`) ) )';
    expect(compiled(query).expression).to.contain(expected);
    expect(compiled(query.clone()).expression).to.contain(expected);
    expect(compiled(query).bindings).to.deep.eq([]);
  });

  it('fails on a driver whose expressions do not name their readable datetimes', () => {
    expect(() => compiled(sqb().select('*').from('grants').whereReadableDatetime('expires_at'))).to.throw(NotSupported, 'SqlExpressions.readableDatetime');
  });
});
