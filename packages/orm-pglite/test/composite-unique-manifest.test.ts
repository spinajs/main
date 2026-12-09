import 'mocha';
import { expect } from 'chai';
import { FrameworkConfiguration } from '@spinajs/configuration';
import '@spinajs/log';
import type { ModelColumn, ModelEntry, ModelIndex } from '@spinajs/manifest';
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

@Connection(CONNECTION)
@Model('pgl_cum_nulls')
@Index(['TenantId', 'Code'], { unique: true, nullsNotDistinct: true })
class PglCumNulls extends ModelBase {
  @Primary()
  public Id: number;

  public TenantId: number;

  public Code: string | null;

  public Name: string;
}

@Connection(CONNECTION)
@Model('pgl_cum_plain')
@Index(['TenantId', 'Code'], { unique: true })
class PglCumPlain extends ModelBase {
  @Primary()
  public Id: number;

  public TenantId: number;

  public Code: string | null;

  public Name: string;

  public Email: string | null;
}

const column = (name: string, family: 'integer' | 'text', primary = false): ModelColumn => ({ name, type: { text: family === 'integer' ? 'number' : 'string' }, primary, nullable: !primary, sql: { family, inferred: true } });

const uniqueEmail: ModelColumn = { name: 'Email', type: { text: 'string' }, primary: false, nullable: true, sql: { family: 'text', unique: true } };

const entry = (className: string, tableName: string, index: ModelIndex, extra: ModelColumn[] = []): ModelEntry => ({
  id: `test-app:${className}`,
  className,
  tableName,
  connection: CONNECTION,
  columns: [column('Id', 'integer', true), column('TenantId', 'integer'), column('Code', 'text'), column('Name', 'text'), ...extra],
  relations: [],
  indexes: [index],
  source: { file: 'test/composite-unique-manifest.test.ts', line: 1, col: 1, package: 'test-app' },
});

const MANIFEST = testManifest({
  models: [
    entry('PglCumCode', 'pgl_cum_code', { columns: ['TenantId', 'Code'], unique: true }),
    entry('PglCumNulls', 'pgl_cum_nulls', { columns: ['TenantId', 'Code'], unique: true, nullsNotDistinct: true }),
    entry('PglCumPlain', 'pgl_cum_plain', { columns: ['TenantId', 'Code'], unique: true }, [uniqueEmail]),
  ],
});

describe('a composite UNIQUE index with db.Models.Source = manifest on PGlite', function () {
  this.timeout(60000);

  let app: TestApp | undefined;
  let driver: PgliteOrmDriver;

  async function rows<T>(table = 'pgl_cum_code'): Promise<T[]> {
    return (await driver.executeOnDb(`SELECT * FROM ${table} ORDER BY 1`, [], QueryContext.Select)) as T[];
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
    await driver.executeOnDb('CREATE TABLE pgl_cum_nulls ("Id" serial PRIMARY KEY, "TenantId" int NOT NULL, "Code" text, "Name" text, CONSTRAINT "uq_pgl_cum_nulls_TenantId_Code" UNIQUE NULLS NOT DISTINCT ("TenantId", "Code"))', [], QueryContext.Schema);
    await driver.executeOnDb('CREATE TABLE pgl_cum_plain ("Id" serial PRIMARY KEY, "TenantId" int NOT NULL, "Code" text, "Name" text, "Email" text, CONSTRAINT "uq_pgl_cum_plain_TenantId_Code" UNIQUE ("TenantId", "Code"), CONSTRAINT "uq_pgl_cum_plain_Email" UNIQUE ("Email"))', [], QueryContext.Schema);
    await orm.reloadTableInfo();
  });

  beforeEach(async () => {
    await driver.executeOnDb('TRUNCATE pgl_cum_code, pgl_cum_nulls, pgl_cum_plain RESTART IDENTITY', [], QueryContext.Schema);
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

  it('a static upsert carrying NULL in a member of a NULLS NOT DISTINCT @Index updates the row it conflicts with', async () => {
    await new PglCumNulls({ TenantId: 1, Code: null, Name: 'first' }).insert();

    await PglCumNulls.insert({ TenantId: 1, Code: null, Name: 'second' }, InsertBehaviour.InsertOrUpdate);

    expect(await rows('pgl_cum_nulls')).to.deep.eq([{ Id: 1, TenantId: 1, Code: null, Name: 'second' }]);
  });

  it('an upsert carrying NULL in a member of a NULLS NOT DISTINCT @Index updates the row it conflicts with', async () => {
    await new PglCumNulls({ TenantId: 1, Code: null, Name: 'first' }).insert();

    await new PglCumNulls({ TenantId: 1, Code: null, Name: 'second' }).insert(InsertBehaviour.InsertOrUpdate);

    expect(await rows('pgl_cum_nulls')).to.deep.eq([{ Id: 1, TenantId: 1, Code: null, Name: 'second' }]);
  });

  it('without NULLS NOT DISTINCT, an upsert carrying NULL in a member inserts a second row', async () => {
    await new PglCumPlain({ TenantId: 1, Code: null, Name: 'first' }).insert();

    await PglCumPlain.insert({ TenantId: 1, Code: null, Name: 'second' }, InsertBehaviour.InsertOrUpdate);

    expect(await rows('pgl_cum_plain')).to.deep.eq([
      { Id: 1, TenantId: 1, Code: null, Name: 'first', Email: null },
      { Id: 2, TenantId: 1, Code: null, Name: 'second', Email: null },
    ]);
  });

  // Were the plain composite flagged too, the row would carry two constraints and the untargeted form fails with 42P10.
  it('without NULLS NOT DISTINCT, a NULL member leaves the composite out of the target, so the unique column it carries is the target', async () => {
    await new PglCumPlain({ TenantId: 1, Code: null, Name: 'first', Email: 'a@x' }).insert();

    await PglCumPlain.insert({ TenantId: 1, Code: null, Name: 'second', Email: 'a@x' }, InsertBehaviour.InsertOrUpdate);

    expect(await rows('pgl_cum_plain')).to.deep.eq([{ Id: 1, TenantId: 1, Code: null, Name: 'second', Email: 'a@x' }]);
  });
});
