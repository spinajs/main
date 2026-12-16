/* eslint-disable @typescript-eslint/no-explicit-any */
import 'mocha';
import { expect } from 'chai';
import '@spinajs/log';
import { DI } from '@spinajs/di';
import { QueryContext, SqlExpressions } from '@spinajs/orm';

import { MsSqlOrmDriver } from '../src/index.js';

describe('mssql sql expressions', function () {
  this.timeout(15000);

  let driver: MsSqlOrmDriver;
  let expressions: SqlExpressions;

  beforeEach(async () => {
    driver = await DI.resolve(MsSqlOrmDriver, [{ Name: 'mssql-expr-test', Driver: 'orm-driver-mssql' } as any]);
    expressions = driver.Container.resolve(SqlExpressions);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('reads epoch milliseconds from SYSUTCDATETIME', () => {
    expect(expressions.epochMillis()).to.eq("DATEDIFF_BIG(MILLISECOND, '19700101', SYSUTCDATETIME())");
  });

  it('reads the database time with one select of that expression', async () => {
    const calls: unknown[][] = [];
    driver.executeOnDb = async (...args: unknown[]) => {
      calls.push(args);
      return [{ ms: '1767225600123' }];
    };

    expect(await driver.epochMillis()).to.eq(1767225600123);
    expect(calls).to.deep.eq([["SELECT DATEDIFF_BIG(MILLISECOND, '19700101', SYSUTCDATETIME()) AS ms", [], QueryContext.Select]]);
  });

  it('concatenates with CONCAT, which needs two arguments', () => {
    expect(expressions.concat('?', '[Name]', '?')).to.eq('CONCAT(?, [Name], ?)');
    expect(expressions.concat('[Name]')).to.eq('[Name]');
  });

  it('reads every non-null datetime as readable', () => {
    expect(expressions.readableDatetime('[g].[expires_at]')).to.eq('[g].[expires_at] IS NOT NULL');
  });

  it('ago() is a DATEADD on SYSDATETIMEOFFSET(), the clock of now()', () => {
    expect(expressions.ago(7, 'day')).to.eq('(DATEADD(day, -7, SYSDATETIMEOFFSET()))');
    expect(driver.ago(30, 'second').Query).to.eq('(DATEADD(second, -30, SYSDATETIMEOFFSET()))');
    expect(driver.ago(5, 'minute').Query).to.eq('(DATEADD(minute, -5, SYSDATETIMEOFFSET()))');
    expect(driver.ago(2, 'hour').Query).to.eq('(DATEADD(hour, -2, SYSDATETIMEOFFSET()))');
  });

  it('takes a row lock as a table hint after the table', () => {
    const sql = (lock: 'update' | 'share') => {
      const select = driver.select().from('t').where('a', 1);
      return (lock === 'update' ? select.forUpdate() : select.forShare()).toDB().expression;
    };

    expect(sql('update')).to.eq('SELECT * FROM [t] WITH (UPDLOCK, ROWLOCK) WHERE [a] = ?');
    expect(sql('share')).to.eq('SELECT * FROM [t] WITH (REPEATABLEREAD, ROWLOCK) WHERE [a] = ?');
    expect(driver.select().from('t').toDB().expression).to.eq('SELECT * FROM [t]');
  });
});
