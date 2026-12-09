/* eslint-disable @typescript-eslint/no-explicit-any */
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { BelongsTo, Connection, IColumnDescriptor, InsertBehaviour, InsertQueryBuilder, Model, ModelBase, Orm, Primary } from '@spinajs/orm';
import type { SingleRelation } from '@spinajs/orm';
import '@spinajs/log';
import * as sinon from 'sinon';

import { ConnectionConf, FakeSqliteDriver } from './fixture.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

@Connection('sqlite')
@Model('upsert_accounts')
class UpsertAccount extends ModelBase {
  @Primary()
  public Id: number;

  public Email: string;

  public Login: string;

  public Name: string;
}

@Connection('sqlite')
@Model('upsert_keys')
class UpsertKeyOnly extends ModelBase {
  @Primary()
  public Id: number;
}

@Connection('sqlite')
@Model('upsert_owned')
class UpsertOwned extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;

  public owner_id: number | null;

  @BelongsTo(UpsertKeyOnly, 'owner_id')
  public Owner: SingleRelation<UpsertKeyOnly>;
}

function col(Name: string, over: Partial<IColumnDescriptor> = {}): IColumnDescriptor {
  return {
    Type: 'VARCHAR',
    MaxLength: 0,
    Comment: '',
    DefaultValue: null,
    NativeType: 'VARCHAR',
    Unsigned: false,
    Nullable: true,
    PrimaryKey: false,
    AutoIncrement: false,
    Name,
    Converter: null,
    Schema: 'sqlite',
    Unique: false,
    Uuid: false,
    Ignore: false,
    IsForeignKey: false,
    ForeignKeyDescription: null,
    Aggregate: false,
    Virtual: false,
    ...over,
  };
}

/** The conflict target insert(InsertOrUpdate) hands to onDuplicate(). */
describe('model upsert conflict target', () => {
  let onDuplicate: sinon.SinonSpy;
  let executeOnDb: sinon.SinonStub;

  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakeSqliteDriver).as('sqlite');
    await DI.resolve(Orm);

    const info = sinon.stub(FakeSqliteDriver.prototype, 'tableInfo');
    info.returns(Promise.resolve(null as any));
    // a primary key is reported Unique too, as the postgres driver does
    info.withArgs('upsert_accounts', undefined).returns(
      Promise.resolve([col('Id', { Type: 'INT', PrimaryKey: true, AutoIncrement: true, Unique: true, Nullable: false }), col('Email', { Unique: true }), col('Login', { Unique: true }), col('Name')]),
    );
    info.withArgs('upsert_keys', undefined).returns(Promise.resolve([col('Id', { Type: 'INT', PrimaryKey: true, Nullable: false })]));
    info.withArgs('upsert_owned', undefined).returns(Promise.resolve([col('Id', { Type: 'INT', PrimaryKey: true, Nullable: false }), col('Name'), col('owner_id', { Type: 'INT', IsForeignKey: true })]));
    await DI.get(Orm)!.reloadTableInfo();

    executeOnDb = sinon.stub(FakeSqliteDriver.prototype, 'executeOnDb').resolves({ RowsAffected: 1, LastInsertId: 1 });
    onDuplicate = sinon.spy(InsertQueryBuilder.prototype, 'onDuplicate');
  });

  afterEach(() => {
    DI.clearCache();
    sinon.restore();
  });

  it('targets the primary key when the row carries it', async () => {
    await new UpsertAccount({ Id: 7, Email: 'a@x.io', Name: 'A' }).insert(InsertBehaviour.InsertOrUpdate);

    expect(onDuplicate.firstCall.args[0]).to.deep.equal(['Id']);
  });

  it('targets the one unique column the row carries when the key is generated', async () => {
    await new UpsertAccount({ Email: 'a@x.io', Name: 'A' }).insert(InsertBehaviour.InsertOrUpdate);

    expect(onDuplicate.firstCall.args[0]).to.deep.equal(['Email']);
  });

  it('keeps the previous default when the row carries several unique columns', async () => {
    await new UpsertAccount({ Email: 'a@x.io', Login: 'a', Name: 'A' }).insert(InsertBehaviour.InsertOrUpdate);

    expect(onDuplicate.firstCall.args[0]).to.equal(undefined);
  });

  it('a model with only key columns has an empty update list, which leaves a conflicting row as it is', async () => {
    await new UpsertKeyOnly({ Id: 7 }).insert(InsertBehaviour.InsertOrUpdate);

    expect(executeOnDb.firstCall.args[0]).to.equal('INSERT INTO `upsert_keys` (`Id`) VALUES (?) ON DUPLICATE KEY UPDATE `Id` = `Id`');
    expect(executeOnDb.firstCall.args[1]).to.deep.equal([7]);
  });

  it('updates only the columns the insert writes: a foreign key the caller did not set, with its relation unset, is left out', async () => {
    await new UpsertOwned({ Id: 7, Name: 'a' }).insert(InsertBehaviour.InsertOrUpdate);

    expect(executeOnDb.firstCall.args[0]).to.equal('INSERT INTO `upsert_owned` (`Id`,`Name`) VALUES (?,?) ON DUPLICATE KEY UPDATE `Name` = VALUES(`Name`)');
  });

  it('writes a foreign key the caller set to null, in VALUES and in the conflict clause', async () => {
    await new UpsertOwned({ Id: 7, Name: 'a', owner_id: null }).insert(InsertBehaviour.InsertOrUpdate);

    expect(executeOnDb.firstCall.args[0]).to.equal('INSERT INTO `upsert_owned` (`Id`,`Name`,`owner_id`) VALUES (?,?,NULL) ON DUPLICATE KEY UPDATE `Name` = VALUES(`Name`),`owner_id` = VALUES(`owner_id`)');
  });

  it('a static upsert on every unique column updates only the ones it writes', async () => {
    await UpsertAccount.insert({ Email: 'a@x.io', Name: 'A' }, InsertBehaviour.InsertOrUpdate);

    expect(executeOnDb.firstCall.args[0]).to.equal('INSERT INTO `upsert_accounts` (`Email`,`Name`) VALUES (?,?) ON DUPLICATE KEY UPDATE `Id` = LAST_INSERT_ID(`Id`),`Email` = VALUES(`Email`),`Name` = VALUES(`Name`)');
  });

  it('an instance that writes no column but its key leaves a conflicting row as it is', async () => {
    const owned = new UpsertOwned({ Id: 7 });
    Reflect.set(owned, 'Name', undefined);

    await owned.insert(InsertBehaviour.InsertOrUpdate);

    expect(executeOnDb.firstCall.args[0]).to.equal('INSERT INTO `upsert_owned` (`Id`,`Name`) VALUES (?,DEFAULT) ON DUPLICATE KEY UPDATE `Id` = `Id`');
  });

  describe('static Model.insert', () => {
    it('targets the one unique column the row carries when the key is generated', async () => {
      await UpsertAccount.insert(new UpsertAccount({ Email: 'a@x.io', Name: 'A' }), InsertBehaviour.InsertOrUpdate);

      expect(onDuplicate.firstCall.args[0]).to.deep.equal(['Email']);
    });

    it('keeps the previous default when the row carries several unique columns', async () => {
      await UpsertAccount.insert({ Email: 'a@x.io', Login: 'a', Name: 'A' }, InsertBehaviour.InsertOrUpdate);

      expect(onDuplicate.firstCall.args[0]).to.equal(undefined);
    });
  });
});
