import 'mocha';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import { FrameworkConfiguration } from '@spinajs/configuration';
import '@spinajs/log';
import { Connection, DateTime as DateTimeColumn, Model, ModelBase, Orm, Primary, QueryContext, UpdatedAt } from '@spinajs/orm';
import { createTestApp, type TestApp } from '@spinajs/testing';

import { PgliteOrmDriver } from '../src/index.js';

const CONNECTION = 'pglite-expression-default';

class PgliteExpressionDefaultConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.set('logger', { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] });
    this.set('db', { StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-pglite', Name: CONNECTION }] });
  }
}

@Connection(CONNECTION)
@Model('pgl_default_page')
class PglDefaultPage extends ModelBase {
  @Primary()
  public Id: number;

  public Slug: string;

  public Token: string;

  @DateTimeColumn()
  public PublishedAt: DateTime;

  @UpdatedAt()
  public ModifiedAt: DateTime;
}

describe('a NOT NULL column with an expression default on PGlite', function () {
  this.timeout(60000);

  let app: TestApp | undefined;

  before(async () => {
    app = await createTestApp({ configuration: PgliteExpressionDefaultConfiguration, register: (c) => c.register(PgliteOrmDriver).as('orm-driver-pglite') });
    const orm = await app.resolve(Orm);
    const driver = orm.Connections.get(CONNECTION) as PgliteOrmDriver;
    await driver.executeOnDb(
      'CREATE TABLE pgl_default_page ("Id" serial PRIMARY KEY, "Slug" text NOT NULL, "Token" text NOT NULL DEFAULT gen_random_uuid()::text, "PublishedAt" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP, "ModifiedAt" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP)',
      [],
      QueryContext.Schema,
    );
    await orm.reloadTableInfo();
  });

  after(async () => {
    await app?.dispose();
  });

  it('is filled by the database when a new model leaves it unset', async () => {
    const page = await PglDefaultPage.create({ Slug: 'home' });

    expect(page.toJSON()).to.deep.eq({ Id: 1, Slug: 'home' });
    await page.refresh();
    expect(page.Token).to.have.length(36);
    expect(page.PublishedAt.isValid).to.eq(true);
    expect(page.ModifiedAt.isValid).to.eq(true);
  });

  it('is filled in the rows of a multi-row insert that leave it unset', async () => {
    await PglDefaultPage.insert([new PglDefaultPage({ Slug: 'a', Token: 'own' }), new PglDefaultPage({ Slug: 'b' })]);

    expect((await PglDefaultPage.where({ Slug: 'a' }).first()).Token).to.eq('own');
    expect((await PglDefaultPage.where({ Slug: 'b' }).first()).Token).to.have.length(36);
  });
});
