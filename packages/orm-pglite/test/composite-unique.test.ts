import 'mocha';
import { expect } from 'chai';
import { FrameworkConfiguration } from '@spinajs/configuration';
import '@spinajs/log';
import { Connection, InsertBehaviour, Model, ModelBase, Orm, Primary, QueryContext } from '@spinajs/orm';
import { createTestApp, type TestApp } from '@spinajs/testing';

import { PgliteOrmDriver } from '../src/index.js';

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
    await orm.reloadTableInfo();
  });

  beforeEach(async () => {
    await driver.executeOnDb('TRUNCATE pgl_cu_code, pgl_cu_member RESTART IDENTITY', [], QueryContext.Schema);
  });

  after(async () => {
    await app?.dispose();
  });

  it('tableInfo() keeps every column of a UNIQUE constraint Unique and names the constraints that hold it', async () => {
    const columns = (await driver.tableInfo('pgl_cu_member')).map((c) => [c.Name, c.Unique, c.UniqueConstraints]);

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

  it('getOrNew() finds the row of the composite UNIQUE it is given', async () => {
    await new PglCuCode({ TenantId: 1, Code: 'a', Name: 'first' }).insert();
    await new PglCuCode({ TenantId: 1, Code: 'b', Name: 'second' }).insert();

    const found = await PglCuCode.getOrNew({ TenantId: 1, Code: 'a' });

    expect(found.Name).to.eq('first');
  });
});
