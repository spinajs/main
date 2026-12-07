import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
// A value import: `@HasMany` reads the list class from the property's `design:type`, which `import type` erases to `Object`.
import { Bool, Connection, DateTime as DateTimeColumn, HasMany, Int64, Json, Model, ModelBase, Orm, Primary, Relation } from '@spinajs/orm';
import { DateTime } from 'luxon';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';
import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf, db } from './common.js';

@Connection('sqlite')
@Model('rt_line')
class RtLine extends ModelBase<RtLine> {
  @Primary()
  public Id: number;

  public item_id: number;

  public Sku: string;
}

@Connection('sqlite')
@Model('rt_item')
class RtItem extends ModelBase<RtItem> {
  @Primary()
  public Id: number;

  public Name: string;

  @DateTimeColumn()
  public At: DateTime;

  @Bool()
  public Flag: boolean;

  @Json()
  public Meta: Record<string, unknown>;

  @Int64()
  public Big: string;

  @HasMany(RtLine, { foreignKey: 'item_id' })
  public Lines: Relation<RtLine, RtItem>;
}

function driver(): SqliteOrmDriver {
  return db().Connections.get('sqlite') as SqliteOrmDriver;
}

const AT = '2026-01-02T03:04:05.123Z';

describe('sqlite fill() reads what dehydrate() writes', function () {
  this.timeout(10000);

  before(() => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });

  beforeEach(async () => {
    await DI.resolve(Orm);
    await driver()
      .schema()
      .createTable('rt_item', (table) => {
        table.int('Id').primaryKey();
        table.string('Name', 32);
        table.dateTime('At');
        table.boolean('Flag');
        table.text('Meta');
        table.bigint('Big');
      });
    await driver()
      .schema()
      .createTable('rt_line', (table) => {
        table.int('Id').primaryKey();
        table.int('item_id');
        table.string('Sku', 8);
      });
    await db().reloadTableInfo();
    await RtItem.insert({ Id: 1, Name: 'a', At: DateTime.fromISO(AT, { zone: 'utc' }), Flag: true, Meta: { k: [1, 2] }, Big: '1' });
    await RtLine.insert({ Id: 10, item_id: 1, Sku: 'x' });
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('columns and a populated has-many survive dehydrateWithRelations() -> JSON -> fill()', async () => {
    const stored = await RtItem.where('Id', 1).populate('Lines').first();
    // sqlite3 rounds integers beyond 2^53 on read, so the unsafe value is set after the read.
    stored.Big = '9007199254740993';
    const copy = new RtItem();
    copy.fill(JSON.parse(JSON.stringify(stored.dehydrateWithRelations())));

    expect(copy.Name).to.equal('a');
    expect(copy.At.toMillis()).to.equal(stored.At.toMillis());
    expect(copy.Flag).to.equal(true);
    expect(copy.Meta).to.deep.equal({ k: [1, 2] });
    expect(copy.Big).to.equal('9007199254740993');
    expect([...copy.Lines].map((l) => [l.Id, l.Sku])).to.deep.equal([[10, 'x']]);
  });

  it('a request body in the documented JSON shape fills the same values', () => {
    const copy = new RtItem(JSON.parse(`{"Name":"a","At":"${AT}","Flag":true,"Meta":{"k":[1,2]},"Big":"9007199254740993","Lines":[{"Id":10,"Sku":"x"}]}`));

    expect(DateTime.isDateTime(copy.At)).to.equal(true);
    expect(copy.At.toISO()).to.equal(AT);
    expect(copy.Flag).to.equal(true);
    expect(copy.Meta).to.deep.equal({ k: [1, 2] });
    expect(copy.Big).to.equal('9007199254740993');
    expect([...copy.Lines].map((l) => [l.Id, l.Sku])).to.deep.equal([[10, 'x']]);
  });
});
