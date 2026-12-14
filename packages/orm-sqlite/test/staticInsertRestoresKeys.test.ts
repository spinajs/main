import { DI } from '@spinajs/di';
import { Connection, Model, ModelBase, Primary, QueryContext, Version } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, registerUowConnection, rows } from './uowFixture.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

@Connection('sqlite')
@Model('sik_entry')
class SikEntry extends ModelBase<SikEntry> {
  @Primary({ generated: 'uuid' })
  public Id: string;

  @Primary({ generated: 'assigned' })
  public Tenant: string;

  public Name: string;

  @Version()
  public Version: number;
}

function connection(): SqliteOrmDriver {
  const driver = db().Connections.get('sqlite');
  if (!(driver instanceof SqliteOrmDriver)) {
    throw new Error('the sqlite connection is not booted');
  }
  return driver;
}

describe('static insert() refused for a missing assigned key', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await connection().executeOnDb('CREATE TABLE sik_entry (Id TEXT NOT NULL, Tenant TEXT NOT NULL, Name TEXT NULL, Version INTEGER NULL, PRIMARY KEY (Id, Tenant))', [], QueryContext.Schema);
    await db().reloadTableInfo();
  });

  after(() => {
    DI.clearCache();
  });

  it('leaves the rows of an array before the refused one without the keys and versions it generated', async () => {
    const data: Array<Partial<SikEntry>> = [{ Tenant: 't1', Name: 'first' }, { Tenant: 't1', Name: 'second' }, { Name: 'no tenant' }];

    await expect(SikEntry.insert(data)).to.be.rejectedWith(/must be assigned/);

    expect(data).to.deep.equal([{ Tenant: 't1', Name: 'first' }, { Tenant: 't1', Name: 'second' }, { Name: 'no tenant' }]);
    expect(await rows('sik_entry')).to.deep.equal([]);
  });

  it('leaves a single row without the key it generated', async () => {
    const data: Partial<SikEntry> = { Name: 'no tenant' };

    await expect(SikEntry.insert(data)).to.be.rejectedWith(/must be assigned/);

    expect(data).to.deep.equal({ Name: 'no tenant' });
    expect(await rows('sik_entry')).to.deep.equal([]);
  });

  it('keeps a key and version the caller supplied on a refused array', async () => {
    const data: Array<Partial<SikEntry>> = [{ Id: 'given', Tenant: 't1', Name: 'first', Version: 4 }, { Name: 'no tenant' }];

    await expect(SikEntry.insert(data)).to.be.rejectedWith(/must be assigned/);

    expect(data).to.deep.equal([{ Id: 'given', Tenant: 't1', Name: 'first', Version: 4 }, { Name: 'no tenant' }]);
  });

  it('gives a model back the version the refused insert overwrote', async () => {
    const kept = new SikEntry();
    kept.Tenant = 't1';
    kept.Name = 'first';
    kept.Version = 4;
    const id = kept.Id;

    await expect(SikEntry.insert([kept, { Name: 'no tenant' }])).to.be.rejectedWith(/must be assigned/);

    expect(kept.Version).to.equal(4);
    expect(kept.Id).to.equal(id);
  });
});
