import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { FrameworkConfiguration } from '@spinajs/configuration';
import '@spinajs/log';
import { Connection, Model, ModelBase, Orm, Primary, QueryContext } from '@spinajs/orm';
import { createTestApp, type TestApp } from '@spinajs/testing';

import { PgliteOrmDriver } from '../src/index.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const CONNECTION = 'pglite-get-or-create';

class PgliteGetOrCreateConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.set('logger', { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] });
    this.set('db', { StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-pglite', Name: CONNECTION }] });
  }
}

@Connection(CONNECTION)
@Model('pgl_goc_member')
class PglGocMember extends ModelBase {
  @Primary()
  public Id: number;

  public Email: string;

  public Name: string;
}

@Connection(CONNECTION)
@Model('pgl_goc_country')
class PglGocCountry extends ModelBase {
  @Primary()
  public Code: string;

  public Name: string;
}

@Connection(CONNECTION)
@Model('pgl_goc_note')
class PglGocNote extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection(CONNECTION)
@Model('pgl_goc_page')
class PglGocPage extends ModelBase {
  @Primary()
  public Id: number;

  public TenantId: number;

  public Slug: string;
}

@Connection(CONNECTION)
@Model('pgl_goc_item')
class PglGocItem extends ModelBase {
  @Primary()
  public TenantId: number;

  @Primary()
  public Code: string;

  public Slug: string;
}

describe('getOrCreate() on PGlite, where the primary key is flagged Unique', function () {
  this.timeout(60000);

  let app: TestApp | undefined;
  let driver: PgliteOrmDriver;

  async function rows(table: string): Promise<Array<Record<string, unknown>>> {
    return (await driver.executeOnDb(`SELECT * FROM ${table} ORDER BY 1`, [], QueryContext.Select)) as Array<Record<string, unknown>>;
  }

  before(async () => {
    app = await createTestApp({ configuration: PgliteGetOrCreateConfiguration, register: (c) => c.register(PgliteOrmDriver).as('orm-driver-pglite') });
    const orm = await app.resolve(Orm);
    driver = orm.Connections.get(CONNECTION) as PgliteOrmDriver;
    await driver.executeOnDb('CREATE TABLE pgl_goc_member ("Id" serial PRIMARY KEY, "Email" text UNIQUE, "Name" text)', [], QueryContext.Schema);
    await driver.executeOnDb('CREATE TABLE pgl_goc_country ("Code" text PRIMARY KEY, "Name" text)', [], QueryContext.Schema);
    await driver.executeOnDb('CREATE TABLE pgl_goc_note ("Id" serial PRIMARY KEY, "Name" text)', [], QueryContext.Schema);
    await driver.executeOnDb('CREATE TABLE pgl_goc_page ("Id" serial PRIMARY KEY, "TenantId" int, "Slug" text)', [], QueryContext.Schema);
    await driver.executeOnDb('CREATE UNIQUE INDEX pgl_goc_page_idx ON pgl_goc_page ("TenantId", "Slug")', [], QueryContext.Schema);
    await driver.executeOnDb('CREATE TABLE pgl_goc_item ("TenantId" int, "Code" text, "Slug" text, PRIMARY KEY ("TenantId", "Code"), UNIQUE ("TenantId", "Slug"))', [], QueryContext.Schema);
    await orm.reloadTableInfo();
  });

  beforeEach(async () => {
    await driver.executeOnDb('TRUNCATE pgl_goc_member, pgl_goc_country, pgl_goc_note, pgl_goc_page, pgl_goc_item RESTART IDENTITY', [], QueryContext.Schema);
  });

  after(async () => {
    await app?.dispose();
  });

  it('inserts a new row when the data carries no key', async () => {
    const member = await PglGocMember.getOrCreate(null, { Email: 'a@x.io', Name: 'first' });

    expect(member.Id).to.eq(1);
    expect(await rows('pgl_goc_member')).to.deep.eq([{ Id: 1, Email: 'a@x.io', Name: 'first' }]);
  });

  it('inserts a row of a model without other unique columns when the data carries no key', async () => {
    const note = await PglGocNote.getOrCreate(null, { Name: 'first' });

    expect(note.Id).to.eq(1);
    expect(await rows('pgl_goc_note')).to.deep.eq([{ Id: 1, Name: 'first' }]);
  });

  it('finds the row of the unique column the data carries', async () => {
    await PglGocMember.create({ Email: 'a@x.io', Name: 'first' });
    await PglGocMember.create({ Email: 'b@x.io', Name: 'second' });

    const member = await PglGocMember.getOrCreate(null, { Email: 'a@x.io', Name: 'changed' });

    expect(member.Name).to.eq('first');
    expect((await rows('pgl_goc_member')).map((r) => r.Email)).to.deep.eq(['a@x.io', 'b@x.io']);
  });

  it('finds the row of the key it is given', async () => {
    await PglGocMember.create({ Email: 'a@x.io', Name: 'first' });
    await PglGocMember.create({ Email: 'b@x.io', Name: 'second' });

    const member = await PglGocMember.getOrCreate(1, { Email: 'a@x.io' });

    expect(member.Name).to.eq('first');
  });

  it('finds the row of the key the data carries when no pk is given', async () => {
    await PglGocCountry.create({ Code: 'DE', Name: 'Germany' });
    await PglGocCountry.create({ Code: 'PL', Name: 'Poland' });

    const country = await PglGocCountry.getOrCreate(null, { Code: 'DE', Name: 'changed' });

    expect(country.Name).to.eq('Germany');
  });

  it('looks up by the pk it is given, not by the key the data carries', async () => {
    await PglGocCountry.create({ Code: 'DE', Name: 'Germany' });

    const country = await PglGocCountry.getOrCreate('DE', { Code: 'AT', Name: 'Austria' });

    expect(country.Name).to.eq('Germany');
    expect((await rows('pgl_goc_country')).map((r) => r.Code)).to.deep.eq(['DE']);
  });

  it('rejects data without the value of a unique column', async () => {
    await PglGocMember.create({ Email: 'a@x.io', Name: 'first' });

    await expect(PglGocMember.getOrCreate(null, { Name: 'second' })).to.be.rejectedWith('value cannot be undefined');
  });

  it('looks up by a composite unique index the data carries in full', async () => {
    await PglGocPage.create({ TenantId: 1, Slug: 'home' });

    expect((await PglGocPage.getOrCreate(null, { TenantId: 2, Slug: 'about' })).TenantId).to.eq(2);
    expect((await PglGocPage.getOrCreate(null, { TenantId: 1, Slug: 'home' })).Id).to.eq(1);
    expect(await rows('pgl_goc_page')).to.have.length(2);
  });

  it('refuses data without a member of the only composite unique key', async () => {
    await PglGocPage.create({ TenantId: 1, Slug: 'home' });
    await PglGocItem.create({ TenantId: 1, Code: 'a', Slug: 'home' });

    await expect(PglGocPage.getOrCreate(null, { Slug: 'home' })).to.be.rejectedWith('(TenantId, Slug)');
    await expect(PglGocItem.getOrCreate(null, { Slug: 'home' })).to.be.rejectedWith('(TenantId, Slug)');
  });
});
