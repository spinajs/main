import 'mocha';
import { expect } from 'chai';
import { FrameworkConfiguration } from '@spinajs/configuration';
import '@spinajs/log';
import { Connection, Model, ModelBase, Orm, Primary, QueryContext } from '@spinajs/orm';
import { createTestApp, type TestApp } from '@spinajs/testing';

import { PgliteOrmDriver } from '../src/index.js';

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

describe('getOrCreate() of a model whose key the database generates on PGlite', function () {
  this.timeout(60000);

  let app: TestApp | undefined;
  let driver: PgliteOrmDriver;

  async function rows(): Promise<Array<{ Id: number; Email: string; Name: string }>> {
    return (await driver.executeOnDb('SELECT * FROM pgl_goc_member ORDER BY 1', [], QueryContext.Select)) as Array<{ Id: number; Email: string; Name: string }>;
  }

  before(async () => {
    app = await createTestApp({ configuration: PgliteGetOrCreateConfiguration, register: (c) => c.register(PgliteOrmDriver).as('orm-driver-pglite') });
    const orm = await app.resolve(Orm);
    driver = orm.Connections.get(CONNECTION) as PgliteOrmDriver;
    await driver.executeOnDb('CREATE TABLE pgl_goc_member ("Id" serial PRIMARY KEY, "Email" text UNIQUE, "Name" text)', [], QueryContext.Schema);
    await orm.reloadTableInfo();
  });

  beforeEach(async () => {
    await driver.executeOnDb('TRUNCATE pgl_goc_member RESTART IDENTITY', [], QueryContext.Schema);
  });

  after(async () => {
    await app?.dispose();
  });

  it('inserts a new row when the data carries no key', async () => {
    const member = await PglGocMember.getOrCreate(null, { Email: 'a@x.io', Name: 'first' });

    expect(member.Id).to.eq(1);
    expect(await rows()).to.deep.eq([{ Id: 1, Email: 'a@x.io', Name: 'first' }]);
  });

  it('finds the row of the unique column the data carries', async () => {
    await PglGocMember.create({ Email: 'a@x.io', Name: 'first' });
    await PglGocMember.create({ Email: 'b@x.io', Name: 'second' });

    const member = await PglGocMember.getOrCreate(null, { Email: 'a@x.io', Name: 'changed' });

    expect(member.Name).to.eq('first');
    expect((await rows()).map((r) => r.Email)).to.deep.eq(['a@x.io', 'b@x.io']);
  });

  it('finds the row of the key it is given', async () => {
    await PglGocMember.create({ Email: 'a@x.io', Name: 'first' });
    await PglGocMember.create({ Email: 'b@x.io', Name: 'second' });

    const member = await PglGocMember.getOrCreate(1, { Email: 'a@x.io' });

    expect(member.Name).to.eq('first');
  });
});
