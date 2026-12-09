import 'mocha';
import * as chai from 'chai';
import _ from 'lodash';

import '@spinajs/log';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { BelongsTo, Connection, CreatedAt, createQuery, InsertBehaviour, InsertQueryBuilder, Model, ModelBase, Orm, OrmDriver, Primary, QueryContext, UpdatedAt } from '@spinajs/orm';
import type { SingleRelation } from '@spinajs/orm';
import { DateTime } from 'luxon';

import { MsSqlOrmDriver } from '../src/index.js';
import { mergeArrays } from './util.js';

const expect = chai.expect;

const CONNECTION = 'mssql-upsert-written';

type ColumnRow = { COLUMN_NAME: string; DATA_TYPE: string; IS_NULLABLE: string; COLUMN_DEFAULT: string | null; IS_IDENTITY: number };

const column = (COLUMN_NAME: string, DATA_TYPE: string, IS_NULLABLE = 'NO'): ColumnRow => ({ COLUMN_NAME, DATA_TYPE, IS_NULLABLE, COLUMN_DEFAULT: null, IS_IDENTITY: 0 });

const TABLES = new Map<string, ColumnRow[]>([
  ['uwc_owner', [column('Id', 'int')]],
  ['uwc_owned', [column('Id', 'int'), column('Name', 'nvarchar', 'YES'), column('owner_id', 'int', 'YES')]],
  ['uwc_stamped', [column('Id', 'int'), column('Name', 'nvarchar', 'YES'), column('CreatedAt', 'datetimeoffset', 'YES'), column('UpdatedAt', 'datetimeoffset', 'YES')]],
]);

const SENT: string[] = [];

/** The real driver with the server taken out: reflection answers from TABLES, an upsert is recorded. */
class UpsertMsSqlDriver extends MsSqlOrmDriver {
  public executeOnDb(stmt: string, params: unknown[], context: QueryContext): Promise<unknown> {
    if (stmt.includes('INFORMATION_SCHEMA.TABLE_CONSTRAINTS')) {
      return Promise.resolve(TABLES.has(String(params[0])) ? [{ COLUMN_NAME: 'Id', CONSTRAINT_TYPE: 'PRIMARY KEY' }] : []);
    }

    if (stmt.includes('INFORMATION_SCHEMA.COLUMNS')) {
      return Promise.resolve(TABLES.get(String(params[0])) ?? []);
    }

    if (context === QueryContext.Insert || context === QueryContext.Upsert) {
      SENT.push(stmt);
      return Promise.resolve([{ ID: null }]);
    }

    return Promise.resolve([]);
  }

  public ping(): Promise<boolean> {
    return Promise.resolve(true);
  }

  public connect(): Promise<OrmDriver> {
    return Promise.resolve(this);
  }

  public disconnect(): Promise<OrmDriver> {
    return Promise.resolve(this);
  }
}

class UpsertConf extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();

    _.mergeWith(
      this.Config,
      {
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
        db: { Connections: [{ Driver: 'orm-driver-mssql-upsert-fake', Name: CONNECTION, Database: 'test' }] },
      },
      mergeArrays,
    );
  }
}

function defineModels() {
  @Connection(CONNECTION)
  @Model('uwc_owner')
  class UwcOwner extends ModelBase<UwcOwner> {
    @Primary()
    public Id: number;
  }

  @Connection(CONNECTION)
  @Model('uwc_owned')
  class UwcOwned extends ModelBase<UwcOwned> {
    @Primary()
    public Id: number;

    public Name: string;

    public owner_id: number | null;

    @BelongsTo(UwcOwner, 'owner_id')
    public Owner: SingleRelation<UwcOwner>;
  }

  @Connection(CONNECTION)
  @Model('uwc_stamped')
  class UwcStamped extends ModelBase<UwcStamped> {
    @Primary()
    public Id: number;

    public Name: string;

    @CreatedAt()
    public CreatedAt: DateTime;

    @UpdatedAt()
    public UpdatedAt: DateTime;
  }

  return { UwcOwner, UwcOwned, UwcStamped };
}

describe('mssql upsert of a model: the conflict clause updates only the columns the insert writes', function () {
  this.timeout(15000);

  let models: ReturnType<typeof defineModels>;

  before(() => {
    models = defineModels();
  });

  after(() => {
    DI.unregister(models.UwcOwner);
    DI.unregister(models.UwcOwned);
    DI.unregister(models.UwcStamped);
    DI.unregister(UpsertConf);
    DI.clearCache();
  });

  beforeEach(async () => {
    DI.clearCache();
    SENT.length = 0;
    DI.register(UpsertConf).as(Configuration);
    DI.register(UpsertMsSqlDriver).as('orm-driver-mssql-upsert-fake');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('leaves out a null foreign key whose relation is unset', async () => {
    await new models.UwcOwned({ Id: 1, Name: 'a', owner_id: null }).insert(InsertBehaviour.InsertOrUpdate);

    expect(SENT).to.have.length(1);
    expect(SENT[0], SENT[0]).to.contain('WHEN MATCHED THEN UPDATE SET [Name] = ? WHEN NOT MATCHED THEN INSERT');
  });

  it('a model that writes no column but its key has a MERGE without WHEN MATCHED', async () => {
    const owned = new models.UwcOwned({ Id: 1, owner_id: null });
    Reflect.set(owned, 'Name', undefined);

    await owned.insert(InsertBehaviour.InsertOrUpdate);

    expect(SENT).to.have.length(1);
    expect(SENT[0], SENT[0]).to.contain('ON (target.[Id] = source.[Id]) WHEN NOT MATCHED THEN INSERT');
    expect(SENT[0], SENT[0]).to.not.contain('WHEN MATCHED THEN UPDATE');
  });

  it('a static upsert of a model without a UNIQUE constraint matches on its key', async () => {
    await models.UwcOwned.insert({ Id: 1, Name: 'a' }, InsertBehaviour.InsertOrUpdate);

    expect(SENT).to.have.length(1);
    expect(SENT[0], SENT[0]).to.contain('ON (target.[Id] = source.[Id]) WHEN MATCHED THEN UPDATE SET [Name] = ?');
  });

  it('leaves the creation time out and sets the update time as update() writes it', async () => {
    await new models.UwcStamped({ Id: 1, Name: 'a' }).insert(InsertBehaviour.InsertOrUpdate);

    expect(SENT).to.have.length(1);
    expect(SENT[0], SENT[0]).to.contain('WHEN MATCHED THEN UPDATE SET [Name] = ?,[UpdatedAt] = ? WHEN NOT MATCHED THEN INSERT');
  });

  it('a model-bound onDuplicate() without columns on a model without a UNIQUE constraint matches on its key', async () => {
    await createQuery(models.UwcOwned, InsertQueryBuilder).query.values({ Id: 1, Name: 'a' }).onDuplicate().update(['Name']);

    expect(SENT[0], SENT[0]).to.contain('ON (target.[Id] = source.[Id]) WHEN MATCHED THEN UPDATE SET [Name] = ?');
  });
});
