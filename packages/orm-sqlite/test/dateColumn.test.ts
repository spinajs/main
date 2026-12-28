import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Connection, DateTime as DateTimeColumn, Model, ModelBase, Orm, Primary, QueryContext } from '@spinajs/orm';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import 'mocha';
import '@spinajs/log';
import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf, db } from './common.js';

@Connection('sqlite')
@Model('date_column')
class DayDoc extends ModelBase<DayDoc> {
  @Primary()
  public Id: number;

  @DateTimeColumn()
  public Day: DateTime;
}

const EARLY = DateTime.fromISO('2026-06-01T00:30:00+14:00', { setZone: true });

const driver = () => db().Connections.get('sqlite') as SqliteOrmDriver;

async function stored(): Promise<string[]> {
  const rows = (await driver().executeOnDb('SELECT Day FROM date_column ORDER BY Id', [], QueryContext.Select)) as { Day: string }[];
  return rows.map((r) => r.Day);
}

describe('sqlite date() column', function () {
  this.timeout(10000);

  before(() => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });

  beforeEach(async () => {
    await DI.resolve(Orm);
    await driver()
      .schema()
      .createTable('date_column', (t) => {
        t.int('Id').primaryKey().autoIncrement();
        t.date('Day').notNull();
      });
    await db().reloadTableInfo();
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('stores the calendar day of the value in its own zone and reads it back as midnight UTC', async () => {
    const { Id } = await DayDoc.create({ Day: EARLY });

    expect(await stored()).to.deep.equal(['2026-06-01']);
    expect((await DayDoc.get(Id)).Day.toISO()).to.equal('2026-06-01T00:00:00.000Z');
  });

  it('keeps the day when a row that was read is saved again', async () => {
    const { Id } = await DayDoc.create({ Day: EARLY });
    const read = await DayDoc.get(Id);
    read.Day = read.Day.plus({ days: 1 });
    await read.update();

    expect(await stored()).to.deep.equal(['2026-06-02']);
  });

  it('compares days in a where', async () => {
    await DayDoc.create({ Day: EARLY });

    expect(await DayDoc.where('Day', EARLY)).to.have.length(1);
    expect(await DayDoc.where('Day', '>', EARLY)).to.have.length(0);
  });
});
