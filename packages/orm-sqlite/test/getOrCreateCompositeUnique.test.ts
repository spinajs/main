import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { Connection, Model, ModelBase, Primary, QueryContext } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, registerUowConnection, rows } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

@Connection('sqlite')
@Model('gcu_page')
class GcuPage extends ModelBase {
  @Primary()
  public Id: number;

  public TenantId: number;

  public Slug: string;

  public Title: string;
}

@Connection('sqlite')
@Model('gcu_member')
class GcuMember extends ModelBase {
  @Primary()
  public Id: number;

  public Email: string;

  public Org: number;

  public Login: string;
}

@Connection('sqlite')
@Model('gcu_item')
class GcuItem extends ModelBase {
  @Primary()
  public TenantId: number;

  @Primary()
  public Code: string;

  public Slug: string;
}

describe('getOrCreate() of a sqlite model with a composite unique key', function () {
  this.timeout(30000);

  const execute = (ddl: string) => (db().Connections.get('sqlite') as SqliteOrmDriver).executeOnDb(ddl, [], QueryContext.Schema);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await execute('CREATE TABLE gcu_page (Id INTEGER PRIMARY KEY AUTOINCREMENT, TenantId INTEGER, Slug TEXT, Title TEXT, UNIQUE (TenantId, Slug))');
    await execute('CREATE TABLE gcu_member (Id INTEGER PRIMARY KEY AUTOINCREMENT, Email TEXT UNIQUE, Org INTEGER, Login TEXT)');
    await execute('CREATE UNIQUE INDEX gcu_member_idx ON gcu_member (Org, Login)');
    await execute('CREATE TABLE gcu_item (TenantId INTEGER NOT NULL, Code TEXT NOT NULL, Slug TEXT, PRIMARY KEY (TenantId, Code), UNIQUE (TenantId, Slug))');
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    for (const table of ['gcu_page', 'gcu_member', 'gcu_item']) {
      await execute(`DELETE FROM ${table}`);
    }
  });

  after(() => {
    DI.clearCache();
  });

  it('creates a row for a key no row has', async () => {
    await GcuPage.create({ TenantId: 1, Slug: 'home', Title: 'first' });

    const page = await GcuPage.getOrCreate(null, { TenantId: 2, Slug: 'home', Title: 'second' });

    expect(page.TenantId).to.eq(2);
    expect(page.Title).to.eq('second');
    expect(await rows('gcu_page')).to.have.length(2);
  });

  it('finds the row of the key the data carries', async () => {
    await GcuPage.create({ TenantId: 1, Slug: 'home', Title: 'first' });
    await GcuPage.create({ TenantId: 2, Slug: 'home', Title: 'second' });

    const page = await GcuPage.getOrCreate(null, { TenantId: 1, Slug: 'home', Title: 'changed' });

    expect(page.Title).to.eq('first');
    expect(await rows('gcu_page')).to.have.length(2);
  });

  it('refuses data that carries no unique key in full', async () => {
    await GcuPage.create({ TenantId: 1, Slug: 'home', Title: 'first' });

    await expect(GcuPage.getOrCreate(null, { Slug: 'home' })).to.be.rejectedWith(InvalidArgument, 'TenantId, Slug');
    expect(await rows('gcu_page')).to.have.length(1);
  });

  it('finds the row of the pk it is given without the composite key', async () => {
    const first = await GcuPage.create({ TenantId: 1, Slug: 'home', Title: 'first' });

    const page = await GcuPage.getOrCreate(first.Id, {});

    expect(page.Title).to.eq('first');
  });

  it('looks up by a unique column alone when the model has one', async () => {
    const first = await GcuMember.create({ Email: 'a@x.io', Org: 1, Login: 'a' });

    expect((await GcuMember.getOrCreate(null, { Email: 'a@x.io' })).Id).to.eq(first.Id);
    expect((await GcuMember.getOrCreate(null, { Email: 'a@x.io', Org: 2, Login: 'b' })).Id).to.eq(first.Id);
    expect(await rows('gcu_member')).to.have.length(1);
  });

  it('does not take a part of a composite primary key for a key', async () => {
    await GcuItem.create({ TenantId: 1, Code: 'a', Slug: 'home' });
    await GcuItem.create({ TenantId: 1, Code: 'b', Slug: 'about' });

    expect((await GcuItem.getOrCreate(null, { TenantId: 1, Slug: 'home' })).Code).to.eq('a');
    await expect(GcuItem.getOrCreate(null, { TenantId: 1 })).to.be.rejectedWith(InvalidArgument, 'TenantId, Slug');
  });
});
