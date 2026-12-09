import 'mocha';
import { expect } from 'chai';
import { FrameworkConfiguration } from '@spinajs/configuration';
import '@spinajs/log';
import type { ModelColumn } from '@spinajs/manifest';
import { Connection, Index, InsertBehaviour, Model, ModelBase, Orm, Primary, QueryContext } from '@spinajs/orm';
import { createTestApp, testManifest, withManifest, type TestApp } from '@spinajs/testing';

import { SqliteOrmDriver } from '../src/index.js';

const CONNECTION = 'sqlite-manifest-composite-unique';

class SqliteManifestConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.set('logger', { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] });
    this.set('db', { Models: { Source: 'manifest' }, StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: CONNECTION }] });
  }
}

@Connection(CONNECTION)
@Model('sq_mcu_member')
@Index(['TenantId', 'Code'], { unique: true })
class SqMcuMember extends ModelBase {
  @Primary()
  public Id: number;

  public TenantId: number;

  public Code: string;

  public Email: string;

  public Name: string;
}

const column = (name: string, family: 'integer' | 'text', options: { primary?: boolean; unique?: boolean } = {}): ModelColumn => ({
  name,
  type: { text: family === 'integer' ? 'number' : 'string' },
  primary: options.primary === true,
  nullable: options.primary !== true,
  sql: { family, inferred: true, ...(options.unique ? { unique: true } : {}) },
});

const MANIFEST = testManifest({
  models: [
    {
      id: 'test-app:SqMcuMember',
      className: 'SqMcuMember',
      tableName: 'sq_mcu_member',
      connection: CONNECTION,
      columns: [column('Id', 'integer', { primary: true }), column('TenantId', 'integer'), column('Code', 'text'), column('Email', 'text', { unique: true }), column('Name', 'text')],
      relations: [],
      indexes: [{ columns: ['TenantId', 'Code'], unique: true }],
      source: { file: 'test/manifestCompositeUnique.test.ts', line: 1, col: 1, package: 'test-app' },
    },
  ],
});

describe('a composite unique @Index and a unique column with db.Models.Source = manifest on SQLite', function () {
  this.timeout(60000);

  let app: TestApp | undefined;
  let driver: SqliteOrmDriver;

  async function names(): Promise<string[]> {
    return ((await driver.executeOnDb('SELECT Name FROM sq_mcu_member ORDER BY Id', [], QueryContext.Select)) as Array<{ Name: string }>).map((r) => r.Name);
  }

  before(async () => {
    app = await createTestApp({
      configuration: SqliteManifestConfiguration,
      register: (c) => {
        c.register(SqliteOrmDriver).as('orm-driver-sqlite');
        withManifest(MANIFEST, 'require')(c);
      },
    });
    const orm = await app.resolve(Orm);
    driver = orm.Connections.get(CONNECTION) as SqliteOrmDriver;
    await driver.executeOnDb('CREATE TABLE sq_mcu_member (Id INTEGER PRIMARY KEY, TenantId INTEGER NOT NULL, Code TEXT NOT NULL, Email TEXT, Name TEXT)', [], QueryContext.Schema);
    await driver.executeOnDb('CREATE UNIQUE INDEX uq_sq_mcu_member_TenantId_Code ON sq_mcu_member (TenantId, Code)', [], QueryContext.Schema);
    await driver.executeOnDb('CREATE UNIQUE INDEX uq_sq_mcu_member_Email ON sq_mcu_member (Email)', [], QueryContext.Schema);
    await orm.reloadTableInfo();
  });

  beforeEach(async () => {
    await driver.executeOnDb('DELETE FROM sq_mcu_member', [], QueryContext.Schema);
  });

  after(async () => {
    await app?.dispose();
  });

  it('a static upsert of a row carrying both constraints inserts it, then updates it', async () => {
    await SqMcuMember.insert({ TenantId: 1, Code: 'a', Email: 'm@x.io', Name: 'first' }, InsertBehaviour.InsertOrUpdate);
    await SqMcuMember.insert({ TenantId: 1, Code: 'a', Email: 'm@x.io', Name: 'second' }, InsertBehaviour.InsertOrUpdate);

    expect(await names()).to.deep.eq(['second']);
  });

  it('an instance upsert of a row carrying both constraints inserts it, then updates it', async () => {
    await new SqMcuMember({ TenantId: 1, Code: 'a', Email: 'm@x.io', Name: 'first' }).insert(InsertBehaviour.InsertOrUpdate);
    await new SqMcuMember({ TenantId: 1, Code: 'a', Email: 'm@x.io', Name: 'second' }).insert(InsertBehaviour.InsertOrUpdate);

    expect(await names()).to.deep.eq(['second']);
  });
});
