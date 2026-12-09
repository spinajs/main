import 'mocha';
import { expect } from 'chai';
import { FrameworkConfiguration } from '@spinajs/configuration';
import '@spinajs/log';
import type { ModelColumn } from '@spinajs/manifest';
import { Connection, Index, InsertBehaviour, Model, ModelBase, Orm, Primary, QueryContext } from '@spinajs/orm';
import { createTestApp, testManifest, withManifest, type TestApp } from '@spinajs/testing';

import { PgliteOrmDriver } from '../src/index.js';

const CONNECTION = 'pglite-composite-unique-manifest';

class PgliteManifestConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.set('logger', { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] });
    this.set('db', { Models: { Source: 'manifest' }, StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-pglite', Name: CONNECTION }] });
  }
}

@Connection(CONNECTION)
@Model('pgl_cum_code')
@Index(['TenantId', 'Code'], { unique: true })
class PglCumCode extends ModelBase {
  @Primary()
  public Id: number;

  public TenantId: number;

  public Code: string;

  public Name: string;
}

const column = (name: string, family: 'integer' | 'text', primary = false): ModelColumn => ({ name, type: { text: family === 'integer' ? 'number' : 'string' }, primary, nullable: !primary, sql: { family, inferred: true } });

const MANIFEST = testManifest({
  models: [
    {
      id: 'test-app:PglCumCode',
      className: 'PglCumCode',
      tableName: 'pgl_cum_code',
      connection: CONNECTION,
      columns: [column('Id', 'integer', true), column('TenantId', 'integer'), column('Code', 'text'), column('Name', 'text')],
      relations: [],
      indexes: [{ columns: ['TenantId', 'Code'], unique: true }],
      source: { file: 'test/composite-unique-manifest.test.ts', line: 1, col: 1, package: 'test-app' },
    },
  ],
});

describe('a composite UNIQUE index with db.Models.Source = manifest on PGlite', function () {
  this.timeout(60000);

  let app: TestApp | undefined;
  let driver: PgliteOrmDriver;

  async function rows<T>(): Promise<T[]> {
    return (await driver.executeOnDb('SELECT * FROM pgl_cum_code ORDER BY 1', [], QueryContext.Select)) as T[];
  }

  before(async () => {
    app = await createTestApp({
      configuration: PgliteManifestConfiguration,
      register: (c) => {
        c.register(PgliteOrmDriver).as('orm-driver-pglite');
        withManifest(MANIFEST, 'require')(c);
      },
    });
    const orm = await app.resolve(Orm);
    driver = orm.Connections.get(CONNECTION) as PgliteOrmDriver;
    await driver.executeOnDb('CREATE TABLE pgl_cum_code ("Id" serial PRIMARY KEY, "TenantId" int NOT NULL, "Code" text NOT NULL, "Name" text, CONSTRAINT "uq_pgl_cum_code_TenantId_Code" UNIQUE ("TenantId", "Code"))', [], QueryContext.Schema);
    await orm.reloadTableInfo();
  });

  beforeEach(async () => {
    await driver.executeOnDb('TRUNCATE pgl_cum_code RESTART IDENTITY', [], QueryContext.Schema);
  });

  after(async () => {
    await app?.dispose();
  });

  it('a static upsert updates the row of the composite UNIQUE it carries', async () => {
    await new PglCumCode({ TenantId: 1, Code: 'a', Name: 'first' }).insert();

    await PglCumCode.insert({ TenantId: 1, Code: 'a', Name: 'second' }, InsertBehaviour.InsertOrUpdate);

    expect(await rows()).to.deep.eq([{ Id: 1, TenantId: 1, Code: 'a', Name: 'second' }]);
  });

  it('an upsert without its key updates the row of the composite UNIQUE it carries', async () => {
    await new PglCumCode({ TenantId: 1, Code: 'a', Name: 'first' }).insert();

    await new PglCumCode({ TenantId: 1, Code: 'a', Name: 'second' }).insert(InsertBehaviour.InsertOrUpdate);

    expect(await rows()).to.deep.eq([{ Id: 1, TenantId: 1, Code: 'a', Name: 'second' }]);
  });

  it('getOrNew() finds the row of the composite UNIQUE it is given', async () => {
    await new PglCumCode({ TenantId: 1, Code: 'a', Name: 'first' }).insert();
    await new PglCumCode({ TenantId: 1, Code: 'b', Name: 'second' }).insert();

    const found = await PglCumCode.getOrNew({ TenantId: 1, Code: 'a' });

    expect(found.Name).to.eq('first');
  });
});
