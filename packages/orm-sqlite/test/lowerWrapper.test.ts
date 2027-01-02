import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { ICompilerOutput, LikeLiteral, Orm, Wrapper } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';
import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf, db } from './common.js';

describe('sqlite Wrapper.Lower', function () {
  this.timeout(60000);

  before(() => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });

  beforeEach(async () => {
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('lower-cases the column of a literal like', () => {
    const driver = db().Connections.get('sqlite');
    const result = driver?.select().from('t').where(Wrapper.Lower('Name'), 'like', LikeLiteral.contains('ac_me')).toDB() as ICompilerOutput;

    expect(result.expression).to.contain("LOWER(`Name`) LIKE ? ESCAPE '~'");
    expect(result.bindings).to.deep.eq(['%ac~_me%']);
  });
});
