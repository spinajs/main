import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Connection, DateTime as DateTimeColumn, Model, ModelBase, Orm, Primary, QueryContext, UpdatedAt } from '@spinajs/orm';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import 'mocha';
import '@spinajs/log';
import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf, db } from './common.js';

@Connection('sqlite')
@Model('defaults_row')
class DefaultsRow extends ModelBase {
  @Primary()
  public Id: number;

  public Code: string;

  public Seen: string;
}

@Connection('sqlite')
@Model('defaults_page')
class DefaultsPage extends ModelBase {
  @Primary()
  public Id: number;

  public Slug: string;

  @DateTimeColumn()
  public PublishedAt: DateTime;

  @UpdatedAt()
  public ModifiedAt: DateTime;
}

const errorOf = (run: () => Promise<unknown>): Promise<unknown> =>
  run().then(
    () => undefined,
    (e: unknown) => e,
  );

describe('sqlite column defaults on a new model', function () {
  this.timeout(10000);

  before(() => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });

  beforeEach(async () => {
    await DI.resolve(Orm);
    await (db().Connections.get('sqlite') as SqliteOrmDriver).executeOnDb("CREATE TABLE defaults_row (Id INTEGER PRIMARY KEY, Code TEXT DEFAULT 'abc', Seen TEXT DEFAULT CURRENT_TIMESTAMP)", [], QueryContext.Schema);
    await (db().Connections.get('sqlite') as SqliteOrmDriver).executeOnDb(
      "CREATE TABLE defaults_page (Id INTEGER PRIMARY KEY, Slug TEXT NOT NULL, PublishedAt DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), ModifiedAt DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))",
      [],
      QueryContext.Schema,
    );
    await db().reloadTableInfo();
  });

  afterEach(() => {
    DI.clearCache();
  });

  it("starts with a literal default's value and leaves an expression default to the insert", async () => {
    const row = new DefaultsRow();
    expect(row.Code).to.equal('abc');
    expect(row.Seen).to.equal(undefined);

    await DefaultsRow.insert(row);
    const [stored] = await DefaultsRow.query().where({ Id: row.Id });
    expect(stored.Code).to.equal('abc');
    expect(stored.Seen).to.match(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  });

  it('refuses a multi-row insert that sets an expression-defaulted column in some rows only', async () => {
    const error = await DefaultsRow.insert([new DefaultsRow({ Seen: '2026-01-01 00:00:00' }), new DefaultsRow()]).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect((error as Error | undefined)?.message).to.contain('sqlite has no DEFAULT inside VALUES');
  });

  it('leaves an unset NOT NULL column to its expression default', async () => {
    const page = await DefaultsPage.create({ Slug: 'home' });

    expect(page.IsDirty).to.equal(false);
    expect(page.toJSON()).to.include({ Slug: 'home' }).and.not.have.any.keys('PublishedAt', 'ModifiedAt');

    page.Slug = 'start';
    await page.update();
    await page.refresh();
    expect(page.Slug).to.equal('start');
    expect(page.PublishedAt.isValid).to.equal(true);
    expect(page.ModifiedAt.isValid).to.equal(true);
  });

  it('leaves the column to the default for every row of a multi-row insert that sets it in none', async () => {
    await DefaultsPage.insert([new DefaultsPage({ Slug: 'a' }), new DefaultsPage({ Slug: 'b' })]);

    const pages = await DefaultsPage.query().orderBy('Slug');
    expect(pages.map((p) => [p.Slug, p.PublishedAt.isValid])).to.deep.equal([
      ['a', true],
      ['b', true],
    ]);
  });

  it('refuses a multi-row insert that sets a NOT NULL expression-defaulted column in some rows only', async () => {
    const stored = await DefaultsPage.create({ Slug: 'a' });
    await stored.refresh();

    const error = await errorOf(() => DefaultsPage.insert([new DefaultsPage({ Slug: 'b', PublishedAt: stored.PublishedAt }), new DefaultsPage({ Slug: 'c' })]));

    expect((error as Error | undefined)?.message).to.contain('sqlite has no DEFAULT inside VALUES');
  });

  it('still refuses null for that column and no value for one without a default', async () => {
    const page = new DefaultsPage({ Slug: 'home' });
    Reflect.set(page, 'PublishedAt', null);

    expect(await errorOf(() => page.insert())).to.have.property('message', 'Field PublishedAt cannot be null');
    expect(await errorOf(() => new DefaultsPage().insert())).to.have.property('message', 'Field Slug cannot be null');
  });
});
