import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Connection, Model, ModelBase, Orm, Primary, UniversalConverter } from '@spinajs/orm';
import { DateTime, Settings, type Zone } from 'luxon';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';
import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf, db } from './common.js';

@Connection('sqlite')
@Model('universal_dt')
class UniversalDt extends ModelBase<UniversalDt> {
  @Primary()
  public Id: number;

  public Type: string;

  @UniversalConverter()
  public Value: unknown;
}

const AT = '2026-01-02T03:04:05.123Z';

function driver(): SqliteOrmDriver {
  return db().Connections.get('sqlite') as SqliteOrmDriver;
}

async function raw(id: number): Promise<unknown> {
  const row = (await driver().select().from('universal_dt').where('Id', id).first()) as { Value: unknown };
  return row.Value;
}

describe('sqlite @UniversalConverter datetime zone', function () {
  this.timeout(10000);

  let zone: Zone;

  before(() => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');

    // Not UTC, so a reader that takes the process zone fails here on any machine.
    zone = Settings.defaultZone;
    Settings.defaultZone = 'Europe/Warsaw';
  });

  after(() => {
    Settings.defaultZone = zone;
  });

  beforeEach(async () => {
    await DI.resolve(Orm);
    await driver()
      .schema()
      .createTable('universal_dt', (table) => {
        table.int('Id').primaryKey();
        table.string('Type', 16);
        table.text('Value');
      });
    await db().reloadTableInfo();
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('a row read from the database is a DateTime in UTC', async () => {
    await driver().insert().into('universal_dt').values({ Id: 1, Type: 'datetime', Value: AT });

    const loaded = await UniversalDt.where('Id', 1).first();
    const value = loaded.Value as DateTime;

    expect(value.zoneName).to.equal('UTC');
    expect(value.toISO()).to.equal(AT);
    expect(loaded.dehydrate().Value).to.equal(AT);
  });

  it('a row stored with an offset reads as the same instant in UTC', async () => {
    await driver().insert().into('universal_dt').values({ Id: 2, Type: 'datetime', Value: '2026-01-02T04:04:05.123+01:00' });

    const value = (await UniversalDt.where('Id', 2).first()).Value as DateTime;

    expect(value.zoneName).to.equal('UTC');
    expect(value.toISO()).to.equal(AT);
  });

  it('a row stored without an offset reads as that instant in UTC', async () => {
    await driver().insert().into('universal_dt').values({ Id: 5, Type: 'datetime', Value: '2026-01-02T03:04:05.123' });

    const value = (await UniversalDt.where('Id', 5).first()).Value as DateTime;

    expect(value.zoneName).to.equal('UTC');
    expect(value.toISO()).to.equal(AT);
  });

  it('a value in another zone is written and dehydrated in UTC', async () => {
    const doc = new UniversalDt({ Id: 3, Type: 'datetime', Value: DateTime.fromISO(AT).setZone('Asia/Tokyo') });

    expect(doc.dehydrate().Value).to.equal(AT);

    await doc.insert();
    expect(await raw(3)).to.equal(AT);
  });

  it('fill() reads the dehydrated text back in UTC', () => {
    const doc = new UniversalDt();
    doc.fill({ Id: 4, Type: 'datetime', Value: AT });

    expect((doc.Value as DateTime).zoneName).to.equal('UTC');
    expect((doc.Value as DateTime).toISO()).to.equal(AT);
  });
});
