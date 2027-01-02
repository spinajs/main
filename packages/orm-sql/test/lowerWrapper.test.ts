import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';

import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { ICompilerOutput, IWhereBuilder, LikeLiteral, Orm, SelectQueryBuilder, Wrapper } from '@spinajs/orm';

import { ConnectionConf, FakeSqliteDriver } from './fixture.js';

describe('Wrapper.Lower', function () {
  this.timeout(15000);

  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');

    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  function sqb() {
    const connection = DI.get(Orm)!.Connections.get('sqlite')!;
    return connection.Container.resolve<SelectQueryBuilder>(SelectQueryBuilder, [connection]).select('*').from('t');
  }

  const compiled = (query: { toDB(): ICompilerOutput | ICompilerOutput[] }): ICompilerOutput => query.toDB() as ICompilerOutput;

  it('lower-cases the column of a literal like', () => {
    const result = compiled(sqb().where(Wrapper.Lower('Name'), 'like', LikeLiteral.contains('ac_me')));

    expect(result.expression).to.contain("LOWER(`Name`) LIKE ? ESCAPE '~'");
    expect(result.bindings).to.deep.eq(['%ac~_me%']);
  });

  it('stays one bracketed condition when the columns are ORed in a group', () => {
    const result = compiled(
      sqb()
        .where('Id', 1)
        .where(function (this: IWhereBuilder<unknown>) {
          this.orWhere(Wrapper.Lower('Name'), 'like', LikeLiteral.contains('a')).orWhere(Wrapper.Lower('Note'), 'like', LikeLiteral.contains('a'));
        }),
    );

    expect(result.expression).to.match(/AND \( ?LOWER\(`Name`\) LIKE \? ESCAPE '~' OR LOWER\(`Note`\) LIKE \? ESCAPE '~' ?\)/);
  });
});
