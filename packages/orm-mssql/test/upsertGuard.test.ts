import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';
import { InvalidArgument, NotSupported } from '@spinajs/exceptions';
import '@spinajs/log';
import { RawQuery } from '@spinajs/orm';
import type { ICompilerOutput, IDriverOptions } from '@spinajs/orm';

import { MsSqlOrmDriver } from '../src/index.js';

describe('mssql upsert guarded by whenSame()', function () {
  this.timeout(15000);

  let driver: MsSqlOrmDriver;
  const options: IDriverOptions = { Name: 'mssql-upsert-guard-test', Driver: 'orm-driver-mssql' };
  const insertPart = 'WHEN NOT MATCHED THEN INSERT   ([Id],[sku],[owner]) VALUES (?,?,?); SELECT SCOPE_IDENTITY() as ID;';

  const upsert = (update: Array<string | RawQuery>, guard?: string): ICompilerOutput => {
    const insert = driver.insert().into('invoice_line').values({ Id: 1, sku: 's', owner: 'a' });
    const duplicate = insert.onDuplicate('Id').update(update);
    if (guard !== undefined) duplicate.whenSame(guard);
    return insert.toDB();
  };

  beforeEach(async () => {
    driver = await DI.resolve(MsSqlOrmDriver, [options]);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('reads the guard from the source and updates each column through CASE under a plain WHEN MATCHED', () => {
    const out = upsert(['sku', 'owner'], 'owner');

    expect(out).to.deep.eq({
      expression:
        'MERGE INTO [invoice_line] WITH (HOLDLOCK) AS target USING (SELECT ? AS [Id], ? AS [owner]) AS source ON (target.[Id] = source.[Id]) ' +
        'WHEN MATCHED THEN UPDATE SET [sku] = CASE WHEN target.[owner] = source.[owner] THEN ? ELSE target.[sku] END ' +
        insertPart,
      bindings: [1, 'a', 's', 1, 's', 'a'],
    });
    expect(out.expression).not.to.contain('WHEN MATCHED AND');
  });

  it('does not repeat a guard that is a conflict column in the source', () => {
    expect(upsert(['sku'], 'Id')).to.deep.eq({
      expression:
        'MERGE INTO [invoice_line] WITH (HOLDLOCK) AS target USING (SELECT ? AS [Id]) AS source ON (target.[Id] = source.[Id]) ' +
        'WHEN MATCHED THEN UPDATE SET [sku] = CASE WHEN target.[Id] = source.[Id] THEN ? ELSE target.[sku] END ' +
        insertPart,
      bindings: [1, 's', 1, 's', 'a'],
    });
  });

  it('has no WHEN MATCHED when the guard column was the only one to update', () => {
    expect(upsert(['owner'], 'owner')).to.deep.eq({
      expression: 'MERGE INTO [invoice_line] WITH (HOLDLOCK) AS target USING (SELECT ? AS [Id]) AS source ON (target.[Id] = source.[Id]) ' + insertPart,
      bindings: [1, 1, 's', 'a'],
    });
  });

  it('without whenSame() compiles as before', () => {
    expect(upsert(['sku', 'owner'])).to.deep.eq({
      expression: 'MERGE INTO [invoice_line] WITH (HOLDLOCK) AS target USING (SELECT ? AS [Id]) AS source ON (target.[Id] = source.[Id]) WHEN MATCHED THEN UPDATE SET [sku] = ?,[owner] = ? ' + insertPart,
      bindings: [1, 's', 'a', 1, 's', 'a'],
    });
  });

  it('refuses a raw expression in the update list', () => {
    expect(() => upsert([RawQuery.create('x = 1')], 'owner')).to.throw(NotSupported);
  });

  it('refuses a guard column the insert does not write', () => {
    expect(() => upsert(['sku'], 'missing'))
      .to.throw(InvalidArgument)
      .with.property('message')
      .that.contains('missing');
  });

  it('declares that its upsert honours the guard', () => {
    expect(driver.supportedFeatures().upsertGuard).to.eq(true);
  });
});
