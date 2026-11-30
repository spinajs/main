import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import '@spinajs/log';
import { IDriverOptions } from '@spinajs/orm';

import { MsSqlOrmDriver, toNamedParameters } from '../src/index.js';

const OWN_TEXT = 'SELECT TOP(1) * FROM INFORMATION_SCHEMA.COLUMNS where TABLE_NAME=? ORDER BY TABLE_NAME';
const OWN_CATALOG_TEXT = 'SELECT TOP(1) * FROM INFORMATION_SCHEMA.COLUMNS where TABLE_NAME=? AND TABLE_CATALOG=? ORDER BY TABLE_NAME';
const otherText = (catalog: string) => `IF DB_ID(?) IS NOT NULL SELECT TOP(1) * FROM ${catalog}.INFORMATION_SCHEMA.COLUMNS where TABLE_NAME=? ORDER BY TABLE_NAME ELSE SELECT TOP(0) NULL AS TABLE_NAME`;

describe('mssql tableExists of a catalog (statements)', function () {
  this.timeout(15000);

  let driver: MsSqlOrmDriver;
  let sent: Array<[string, unknown[]]>;
  let rows: unknown[];

  beforeEach(async () => {
    const options: IDriverOptions = { Name: 'mssql-table-exists', Driver: 'orm-driver-mssql', Database: 'own' };
    driver = await DI.resolve(MsSqlOrmDriver, [options]);
    sent = [];
    rows = [];
    driver.executeOnDb = (stmt: string, params: unknown[]) => (sent.push([stmt, params]), Promise.resolve(rows));
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('reads the connection database through the unqualified view without a catalog', async () => {
    await driver.schema().tableExists('t');

    expect(sent).to.deep.equal([[OWN_TEXT, ['t']]]);
  });

  it('reads the connection database through the unqualified view when the catalog is its own', async () => {
    await driver.schema().tableExists('t', 'own');

    expect(sent).to.deep.equal([[OWN_CATALOG_TEXT, ['t', 'own']]]);
  });

  it('reads the view of another database in one statement, guarded by DB_ID', async () => {
    rows = [{ TABLE_NAME: 't' }];

    expect(await driver.schema().tableExists('t', 'other')).to.equal(true);
    expect(sent).to.deep.equal([[otherText('[other]'), ['other', 't']]]);
  });

  it('answers false for another database where the guard returns no row', async () => {
    expect(await driver.schema().tableExists('t', 'missing')).to.equal(false);
  });

  it('quotes the name of the other database', async () => {
    await driver.schema().tableExists('t', 'v4_ox_50 q.x]?');

    expect(sent[0][0]).to.equal(otherText('[v4_ox_50 q.x]]?]'));
    // what executeOnDb sends: the ? of the name is not taken for a placeholder
    expect(toNamedParameters(sent[0][0], 2)).to.contain('IF DB_ID(@p0) IS NOT NULL SELECT TOP(1) * FROM [v4_ox_50 q.x]]?].INFORMATION_SCHEMA.COLUMNS where TABLE_NAME=@p1');
  });

  it('refuses another database whose name holds a backtick, which the driver strips from every statement', async () => {
    const error: unknown = await driver
      .schema()
      .tableExists('t', 'a`b')
      .then(
        () => undefined,
        (e: unknown) => e,
      );

    expect(error).to.be.instanceOf(InvalidArgument).and.have.property('message').that.contains('a`b');
    expect(sent).to.deep.equal([]);
  });
});
