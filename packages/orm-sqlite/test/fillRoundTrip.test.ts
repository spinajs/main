import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
// A value import: `@HasMany` reads the list class from the property's `design:type`, which `import type` erases to `Object`.
import { Bool, Connection, DateTime as DateTimeColumn, HasMany, Int64, Json, Model, ModelBase, Orm, Primary, QueryContext, Relation, Set as SetColumn, UniversalConverter, Uuid } from '@spinajs/orm';
import { TimeSpan } from '@spinajs/util';
import { DateTime, Settings } from 'luxon';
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

  @SetColumn()
  public Tags: string[];

  // A TIME column gets SqlTimeValueConverter from its native type, not from a decorator.
  public Span: TimeSpan;

  public Type: string;

  @UniversalConverter()
  public Value: unknown;

  @HasMany(RtLine, { foreignKey: 'item_id' })
  public Lines: Relation<RtLine, RtItem>;
}

@Connection('sqlite')
@Model('rt_ref')
class RtRef extends ModelBase<RtRef> {
  @Primary()
  public Id: number;

  @Uuid()
  public Ref: string;
}

function driver(): SqliteOrmDriver {
  return db().Connections.get('sqlite') as SqliteOrmDriver;
}

const AT = '2026-01-02T03:04:05.123Z';
const REF = '0f8fad5b-d9cb-469f-a165-70867728950e';

describe('sqlite fill() reads what dehydrateWithRelations() writes', function () {
  this.timeout(10000);

  before(() => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });

  beforeEach(async () => {
    await DI.resolve(Orm);
    await driver().executeOnDb(
      'CREATE TABLE rt_item (Id INTEGER PRIMARY KEY, Name VARCHAR(32), At TEXT, Flag INTEGER, Meta TEXT, Big BIGINT, Tags TEXT, Span TIME, Type TEXT, Value TEXT)',
      [],
      QueryContext.Schema,
    );
    await driver().executeOnDb('CREATE TABLE rt_line (Id INTEGER PRIMARY KEY, item_id INTEGER, Sku VARCHAR(8))', [], QueryContext.Schema);
    await driver().executeOnDb('CREATE TABLE rt_ref (Id INTEGER PRIMARY KEY, Ref BLOB)', [], QueryContext.Schema);
    await db().reloadTableInfo();
    await RtItem.insert({
      Id: 1,
      Name: 'a',
      At: DateTime.fromISO(AT, { zone: 'utc' }),
      Flag: true,
      Meta: { k: [1, 2] },
      Big: '1',
      Tags: ['p', 'q'],
      Span: TimeSpan.fromMinutes(90),
      Type: 'number',
      Value: 42,
    });
    await RtLine.insert({ Id: 10, item_id: 1, Sku: 'x' });
    await RtRef.insert({ Id: 1, Ref: REF });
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

    expect(copy.dehydrateWithRelations()).to.deep.equal(stored.dehydrateWithRelations());
    expect(copy.Id).to.equal(1);
    expect(copy.Name).to.equal('a');
    expect(copy.At.toMillis()).to.equal(stored.At.toMillis());
    expect(copy.Flag).to.equal(true);
    expect(copy.Meta).to.deep.equal({ k: [1, 2] });
    expect(copy.Big).to.equal('9007199254740993');
    expect(copy.Tags).to.deep.equal(['p', 'q']);
    expect(copy.Span).to.be.instanceOf(TimeSpan);
    expect(copy.Span.totalMinutes).to.equal(90);
    expect(copy.Type).to.equal('number');
    expect(copy.Value).to.equal(42);
    expect([...copy.Lines].map((l) => [l.Id, l.item_id, l.Sku])).to.deep.equal([[10, 1, 'x']]);
  });

  it.skip('a @Uuid() column survives dehydrateWithRelations() -> JSON -> fill()', async () => {
    // @Uuid() dehydrates to a Buffer; fixed in HY-8 (v4-ox-hy8-orm-uuid-dehydrates-text)
    const stored = await RtRef.where('Id', 1).first();
    const copy = new RtRef();
    copy.fill(JSON.parse(JSON.stringify(stored.dehydrateWithRelations())));

    expect(copy.dehydrateWithRelations()).to.deep.equal(stored.dehydrateWithRelations());
    expect(copy.Ref).to.equal(REF);
  });

  it('a @UniversalConverter() value of type datetime survives dehydrateWithRelations() -> JSON -> fill()', async () => {
    // A zone other than UTC, so the case fails where a reader takes the process zone, also on a UTC machine.
    const zone = Settings.defaultZone;
    Settings.defaultZone = 'Europe/Warsaw';
    try {
      const stored = await RtItem.where('Id', 1).first();
      stored.Type = 'datetime';
      stored.Value = DateTime.fromISO(AT, { zone: 'utc' });
      const copy = new RtItem();
      copy.fill(JSON.parse(JSON.stringify(stored.dehydrateWithRelations())));

      expect(copy.dehydrateWithRelations()).to.deep.equal(stored.dehydrateWithRelations());
    } finally {
      Settings.defaultZone = zone;
    }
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
