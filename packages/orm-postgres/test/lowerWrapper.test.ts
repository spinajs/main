import 'mocha';
import { expect } from 'chai';
// Registers the concrete logger; Orm.resolve() logs through it.
import '@spinajs/log';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { LikeLiteral, Orm, SelectQueryBuilder, Wrapper } from '@spinajs/orm';
import { ConnectionConf, FakePostgresDriver } from './fixture.js';

describe('postgres Wrapper.Lower', function () {
  this.timeout(15000);

  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakePostgresDriver).as('postgres');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('lower-cases the column of a literal like', () => {
    const connection = DI.get(Orm)!.Connections.get('postgres')!;
    const result = connection.Container.resolve(SelectQueryBuilder, [connection]).select('*').from('t').where(Wrapper.Lower('Name'), 'like', LikeLiteral.contains('ac_me')).toDB();

    expect(result.expression).to.contain(`LOWER("Name") LIKE ? ESCAPE '~'`);
    expect(result.bindings).to.deep.eq(['%ac~_me%']);
  });
});
