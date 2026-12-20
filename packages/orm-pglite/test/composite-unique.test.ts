import 'mocha';
import * as chai from 'chai';
import { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { FrameworkConfiguration } from '@spinajs/configuration';
import '@spinajs/log';
import { Connection, InsertBehaviour, Model, ModelBase, Orm, Primary, QueryContext } from '@spinajs/orm';
import { createTestApp, type TestApp } from '@spinajs/testing';

import { PgliteOrmDriver } from '../src/index.js';

chai.use(chaiAsPromised);

const CONNECTION = 'pglite-composite-unique';

class PgliteCompositeUniqueConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.set('logger', { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] });
    this.set('db', { StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-pglite', Name: CONNECTION }] });
  }
}

@Connection(CONNECTION)
@Model('pgl_cu_code')
class PglCuCode extends ModelBase {
  @Primary()
  public Id: number;

  public TenantId: number;

  public Code: string;

  public Name: string;
}

@Connection(CONNECTION)
@Model('pgl_cu_member')
class PglCuMember extends ModelBase {
  @Primary()
  public Id: number;

  public TenantId: number;

  public Code: string;

  public Email: string;

  public Name: string;
}

@Connection(CONNECTION)
@Model('pgl_cu_tenant')
class PglCuTenant extends ModelBase {
  @Primary()
  public Id: number;

  public TenantId: number;

  public Code: string;

  public Name: string;
}

@Connection(CONNECTION)
@Model('pgl_cu_deferred')
class PglCuDeferred extends ModelBase {
  @Primary()
  public Id: number;

  public Email: string;

  public Name: string;
}

@Connection(CONNECTION)
@Model('pgl_cu_indexed')
class PglCuIndexed extends ModelBase {
  @Primary()
  public Id: number;

  public TenantId: number;

  public Code: string;

  public Name: string;
}

@Connection(CONNECTION)
@Model('pgl_cu_included')
class PglCuIncluded extends ModelBase {
  @Primary()
  public Id: number;

  public Code: string;

  public Name: string;
}

@Connection(CONNECTION)
@Model('pgl_cu_redundant')
class PglCuRedundant extends ModelBase {
  @Primary()
  public Id: number;

  public Code: string;

  public Name: string;
}

@Connection(CONNECTION)
@Model('pgl_cu_tenant_key')
class PglCuTenantKey extends ModelBase {
  @Primary()
  public TenantId: number;

  @Primary()
  public Id: number;

  public Code: string;

  public Name: string;
}

@Connection(CONNECTION)
@Model('pgl_cu_nulls')
class PglCuNulls extends ModelBase {
  @Primary()
  public Id: number;

  public TenantId: number;

  public Code: string | null;

  public Name: string;
}

@Connection(CONNECTION)
@Model('pgl_cu_nulls_twice')
class PglCuNullsTwice extends ModelBase {
  @Primary()
  public Id: number;

  public TenantId: number;

  public Code: string | null;

  public Name: string;
}

describe('a composite UNIQUE constraint on PGlite', function () {
  this.timeout(60000);

  let app: TestApp | undefined;
  let driver: PgliteOrmDriver;

  async function rows<T>(table: string): Promise<T[]> {
    return (await driver.executeOnDb(`SELECT * FROM ${table} ORDER BY 1`, [], QueryContext.Select)) as T[];
  }

  before(async () => {
    app = await createTestApp({ configuration: PgliteCompositeUniqueConfiguration, register: (c) => c.register(PgliteOrmDriver).as('orm-driver-pglite') });
    const orm = await app.resolve(Orm);
    driver = orm.Connections.get(CONNECTION) as PgliteOrmDriver;
    await driver.executeOnDb('CREATE TABLE pgl_cu_code ("Id" serial PRIMARY KEY, "TenantId" int NOT NULL, "Code" text NOT NULL, "Name" text, UNIQUE ("TenantId", "Code"))', [], QueryContext.Schema);
    await driver.executeOnDb('CREATE TABLE pgl_cu_member ("Id" serial PRIMARY KEY, "TenantId" int, "Code" text, "Email" text UNIQUE, "Name" text, UNIQUE ("TenantId", "Code"))', [], QueryContext.Schema);
    // UNIQUE ("TenantId", "Id") is what a composite foreign key from a tenant's rows needs
    await driver.executeOnDb('CREATE TABLE pgl_cu_tenant ("Id" serial PRIMARY KEY, "TenantId" int NOT NULL, "Code" text NOT NULL, "Name" text, UNIQUE ("TenantId", "Id"), UNIQUE ("TenantId", "Code"))', [], QueryContext.Schema);
    await driver.executeOnDb('CREATE TABLE pgl_cu_deferred ("Id" serial PRIMARY KEY, "Email" text UNIQUE DEFERRABLE, "Name" text)', [], QueryContext.Schema);
    await driver.executeOnDb('CREATE TABLE pgl_cu_indexed ("Id" serial PRIMARY KEY, "TenantId" int NOT NULL, "Code" text NOT NULL, "Name" text)', [], QueryContext.Schema);
    await driver.executeOnDb('CREATE UNIQUE INDEX pgl_cu_indexed_tc ON pgl_cu_indexed ("TenantId", "Code")', [], QueryContext.Schema);
    await driver.executeOnDb('CREATE UNIQUE INDEX pgl_cu_indexed_name ON pgl_cu_indexed ("Name") WHERE "Name" IS NOT NULL', [], QueryContext.Schema);
    // a foreign key of another table may carry the name of this table's UNIQUE constraint
    await driver.executeOnDb('CREATE TABLE pgl_cu_named ("Id" serial PRIMARY KEY, "Code" text CONSTRAINT pgl_cu_shared UNIQUE, "Ref" int)', [], QueryContext.Schema);
    await driver.executeOnDb('CREATE TABLE pgl_cu_named_ref ("Id" serial PRIMARY KEY, "Ref" int CONSTRAINT pgl_cu_shared REFERENCES pgl_cu_named ("Id"))', [], QueryContext.Schema);
    await driver.executeOnDb('CREATE TABLE pgl_cu_included ("Id" serial PRIMARY KEY, "Code" text, "Name" text, UNIQUE ("Code") INCLUDE ("Name"))', [], QueryContext.Schema);
    await driver.executeOnDb('CREATE TABLE pgl_cu_redundant ("Id" serial PRIMARY KEY, "Code" text UNIQUE, "Name" text)', [], QueryContext.Schema);
    await driver.executeOnDb('CREATE UNIQUE INDEX pgl_cu_redundant_again ON pgl_cu_redundant ("Code")', [], QueryContext.Schema);
    await driver.executeOnDb('CREATE TABLE pgl_cu_nulls ("Id" serial PRIMARY KEY, "TenantId" int NOT NULL, "Code" text, "Name" text, UNIQUE NULLS NOT DISTINCT ("TenantId", "Code"))', [], QueryContext.Schema);
    await driver.executeOnDb('CREATE TABLE pgl_cu_nulls_twice ("Id" serial PRIMARY KEY, "TenantId" int NOT NULL, "Code" text, "Name" text, UNIQUE ("TenantId", "Code"))', [], QueryContext.Schema);
    await driver.executeOnDb('CREATE UNIQUE INDEX pgl_cu_nulls_twice_nnd ON pgl_cu_nulls_twice ("TenantId", "Code") NULLS NOT DISTINCT', [], QueryContext.Schema);
    await driver.executeOnDb('CREATE TABLE pgl_cu_tenant_key ("TenantId" int, "Id" serial, "Code" text NOT NULL, "Name" text, PRIMARY KEY ("TenantId", "Id"), UNIQUE ("TenantId", "Code"))', [], QueryContext.Schema);
    // neither is a conflict target: an expression part, and a table of the same name in another schema
    await driver.executeOnDb('CREATE UNIQUE INDEX pgl_cu_code_lower ON pgl_cu_code ("TenantId", lower("Code"))', [], QueryContext.Schema);
    await driver.executeOnDb('CREATE SCHEMA pgl_cu_other', [], QueryContext.Schema);
    await driver.executeOnDb('CREATE TABLE pgl_cu_other.pgl_cu_member ("Id" serial PRIMARY KEY, "Name" text UNIQUE)', [], QueryContext.Schema);
    await orm.reloadTableInfo();
  });

  beforeEach(async () => {
    await driver.executeOnDb('TRUNCATE pgl_cu_code, pgl_cu_member, pgl_cu_tenant, pgl_cu_deferred, pgl_cu_indexed, pgl_cu_included, pgl_cu_redundant, pgl_cu_tenant_key, pgl_cu_nulls, pgl_cu_nulls_twice RESTART IDENTITY', [], QueryContext.Schema);
  });

  after(async () => {
    await app?.dispose();
  });

  it('tableInfo() keeps every column of a UNIQUE constraint Unique and names the constraints that hold it', async () => {
    const columns = (await driver.schema().tableInfo('pgl_cu_member')).map((c) => [c.Name, c.Unique, c.UniqueConstraints]);

    expect(columns).to.deep.eq([
      ['Id', true, undefined],
      ['TenantId', true, ['pgl_cu_member_TenantId_Code_key']],
      ['Code', true, ['pgl_cu_member_TenantId_Code_key']],
      ['Email', true, ['pgl_cu_member_Email_key']],
      ['Name', false, undefined],
    ]);
  });

  it('an upsert of a new row without its key inserts it', async () => {
    await new PglCuCode({ TenantId: 1, Code: 'a', Name: 'first' }).insert(InsertBehaviour.InsertOrUpdate);

    expect(await rows('pgl_cu_code')).to.deep.eq([{ Id: 1, TenantId: 1, Code: 'a', Name: 'first' }]);
  });

  it('an upsert without its key updates the row of the composite UNIQUE it carries', async () => {
    await new PglCuCode({ TenantId: 1, Code: 'a', Name: 'first' }).insert();

    await new PglCuCode({ TenantId: 1, Code: 'a', Name: 'second' }).insert(InsertBehaviour.InsertOrUpdate);

    expect(await rows('pgl_cu_code')).to.deep.eq([{ Id: 1, TenantId: 1, Code: 'a', Name: 'second' }]);
  });

  it('a static upsert updates the row of the composite UNIQUE it carries', async () => {
    await new PglCuCode({ TenantId: 1, Code: 'a', Name: 'first' }).insert();

    await PglCuCode.insert({ TenantId: 1, Code: 'a', Name: 'second' }, InsertBehaviour.InsertOrUpdate);

    expect(await rows('pgl_cu_code')).to.deep.eq([{ Id: 1, TenantId: 1, Code: 'a', Name: 'second' }]);
  });

  it('an upsert carrying part of a composite UNIQUE targets the single unique column it carries', async () => {
    await new PglCuMember({ TenantId: 1, Email: 'm@x.io', Name: 'first' }).insert();

    await new PglCuMember({ TenantId: 2, Email: 'm@x.io', Name: 'second' }).insert(InsertBehaviour.InsertOrUpdate);

    expect(await rows('pgl_cu_member')).to.deep.eq([{ Id: 1, TenantId: 2, Code: null, Email: 'm@x.io', Name: 'second' }]);
  });

  it('a static upsert carrying its key and a composite UNIQUE conflicts on the composite', async () => {
    await new PglCuCode({ TenantId: 1, Code: 'a', Name: 'first' }).insert();

    await PglCuCode.insert({ Id: 7, TenantId: 1, Code: 'a', Name: 'second' }, InsertBehaviour.InsertOrUpdate);

    expect(await rows('pgl_cu_code')).to.deep.eq([{ Id: 1, TenantId: 1, Code: 'a', Name: 'second' }]);
  });

  it('an upsert carrying two unique constraints keeps the untargeted form', async () => {
    const upsert = new PglCuMember({ TenantId: 1, Code: 'a', Email: 'm@x.io', Name: 'first' }).insert(InsertBehaviour.InsertOrUpdate);

    await expect(upsert).to.be.rejectedWith('there is no unique or exclusion constraint matching the ON CONFLICT specification');
  });

  it('a UNIQUE that holds the key does not count as a business key', async () => {
    await new PglCuTenant({ TenantId: 1, Code: 'a', Name: 'first' }).insert();

    await PglCuTenant.insert({ TenantId: 1, Code: 'a', Name: 'second' }, InsertBehaviour.InsertOrUpdate);

    expect(await rows('pgl_cu_tenant')).to.deep.eq([{ Id: 1, TenantId: 1, Code: 'a', Name: 'second' }]);
  });

  it('a static upsert carrying its key passes over a UNIQUE that holds the key', async () => {
    await new PglCuTenant({ TenantId: 1, Code: 'a', Name: 'first' }).insert();

    await PglCuTenant.insert({ Id: 7, TenantId: 1, Code: 'a', Name: 'second' }, InsertBehaviour.InsertOrUpdate);

    expect(await rows('pgl_cu_tenant')).to.deep.eq([{ Id: 1, TenantId: 1, Code: 'a', Name: 'second' }]);
  });

  it('a DEFERRABLE UNIQUE is no conflict target: an upsert of a new row inserts it', async () => {
    await new PglCuDeferred({ Email: 'm@x.io', Name: 'first' }).insert(InsertBehaviour.InsertOrUpdate);

    expect(await rows('pgl_cu_deferred')).to.deep.eq([{ Id: 1, Email: 'm@x.io', Name: 'first' }]);
    expect((await driver.schema().tableInfo('pgl_cu_deferred')).map((c) => [c.Name, c.Unique, c.UniqueConstraints])).to.deep.eq([
      ['Id', true, undefined],
      ['Email', true, []],
      ['Name', false, undefined],
    ]);
  });

  it('a plain unique index is a conflict target, a partial one is not', async () => {
    await new PglCuIndexed({ TenantId: 1, Code: 'a', Name: 'first' }).insert();

    await new PglCuIndexed({ TenantId: 1, Code: 'a', Name: 'second' }).insert(InsertBehaviour.InsertOrUpdate);

    expect(await rows('pgl_cu_indexed')).to.deep.eq([{ Id: 1, TenantId: 1, Code: 'a', Name: 'second' }]);
  });

  it("tableInfo() does not take another table's constraint of the same name", async () => {
    const ref = (await driver.schema().tableInfo('pgl_cu_named')).find((c) => c.Name === 'Ref');

    expect([ref?.Unique, ref?.UniqueConstraints]).to.deep.eq([false, undefined]);
  });

  it('the INCLUDE columns of a unique index are not part of its target', async () => {
    await new PglCuIncluded({ Code: 'a', Name: 'first' }).insert();

    await new PglCuIncluded({ Code: 'a', Name: 'second' }).insert(InsertBehaviour.InsertOrUpdate);

    expect(await rows('pgl_cu_included')).to.deep.eq([{ Id: 1, Code: 'a', Name: 'second' }]);
  });

  it('a redundant unique index on the columns of a UNIQUE is the same target', async () => {
    await new PglCuRedundant({ Code: 'a', Name: 'first' }).insert();

    await new PglCuRedundant({ Code: 'a', Name: 'second' }).insert(InsertBehaviour.InsertOrUpdate);

    expect(await rows('pgl_cu_redundant')).to.deep.eq([{ Id: 1, Code: 'a', Name: 'second' }]);
  });

  it('with a composite key, a UNIQUE sharing only part of it is a business key', async () => {
    await new PglCuTenantKey({ TenantId: 1, Code: 'a', Name: 'first' }).insert();

    await PglCuTenantKey.insert({ TenantId: 1, Code: 'a', Name: 'second' }, InsertBehaviour.InsertOrUpdate);

    expect(await rows('pgl_cu_tenant_key')).to.deep.eq([{ TenantId: 1, Id: 1, Code: 'a', Name: 'second' }]);
  });

  it('a static upsert carrying NULL in a UNIQUE NULLS NOT DISTINCT member updates the row it conflicts with', async () => {
    await new PglCuNulls({ TenantId: 1, Code: null, Name: 'first' }).insert();

    await PglCuNulls.insert({ TenantId: 1, Code: null, Name: 'second' }, InsertBehaviour.InsertOrUpdate);

    expect(await rows('pgl_cu_nulls')).to.deep.eq([{ Id: 1, TenantId: 1, Code: null, Name: 'second' }]);
  });

  it('an upsert carrying NULL in a UNIQUE NULLS NOT DISTINCT member updates the row it conflicts with', async () => {
    await new PglCuNulls({ TenantId: 1, Code: null, Name: 'first' }).insert();

    await new PglCuNulls({ TenantId: 1, Code: null, Name: 'second' }).insert(InsertBehaviour.InsertOrUpdate);

    expect(await rows('pgl_cu_nulls')).to.deep.eq([{ Id: 1, TenantId: 1, Code: null, Name: 'second' }]);
  });

  it('a static upsert of an object without a member of a composite UNIQUE targets the unique column it carries', async () => {
    await new PglCuMember({ TenantId: 1, Email: 'm@x.io', Name: 'first' }).insert();

    await PglCuMember.insert({ TenantId: 2, Email: 'm@x.io', Name: 'second' }, InsertBehaviour.InsertOrUpdate);

    expect(await rows('pgl_cu_member')).to.deep.eq([{ Id: 1, TenantId: 2, Code: null, Email: 'm@x.io', Name: 'second' }]);
  });

  it('a plain UNIQUE on the columns of a NULLS NOT DISTINCT one does not hide it from a row with a NULL member', async () => {
    await new PglCuNullsTwice({ TenantId: 1, Code: null, Name: 'first' }).insert();

    await PglCuNullsTwice.insert({ TenantId: 1, Code: null, Name: 'second' }, InsertBehaviour.InsertOrUpdate);

    expect(await rows('pgl_cu_nulls_twice')).to.deep.eq([{ Id: 1, TenantId: 1, Code: null, Name: 'second' }]);
  });

  it('tableInfo() names the UNIQUE NULLS NOT DISTINCT constraints of a column', async () => {
    const columns = (await driver.schema().tableInfo('pgl_cu_nulls')).map((c) => [c.Name, c.UniqueConstraints, c.NullsNotDistinct]);

    expect(columns).to.deep.eq([
      ['Id', undefined, undefined],
      ['TenantId', ['pgl_cu_nulls_TenantId_Code_key'], ['pgl_cu_nulls_TenantId_Code_key']],
      ['Code', ['pgl_cu_nulls_TenantId_Code_key'], ['pgl_cu_nulls_TenantId_Code_key']],
      ['Name', undefined, undefined],
    ]);
  });

  it('getOrNew() finds the row of the composite UNIQUE it is given', async () => {
    await new PglCuCode({ TenantId: 1, Code: 'a', Name: 'first' }).insert();
    await new PglCuCode({ TenantId: 1, Code: 'b', Name: 'second' }).insert();

    const found = await PglCuCode.getOrNew({ TenantId: 1, Code: 'a' });

    expect(found.Name).to.eq('first');
  });
});
