import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Connection, DateTime as DateTimeColumn, IBuilder, ICompilerOutput, IWhereBuilder, Json, Model, ModelBase, Orm, Primary } from '@spinajs/orm';
import { expect } from 'chai';
import { DateTime, Settings } from 'luxon';
import 'mocha';
import '@spinajs/log';
import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf, db } from './common.js';

@Connection('sqlite')
@Model('bc_text')
class BcText extends ModelBase<BcText> {
  @Primary()
  public Id: number;

  @DateTimeColumn()
  public At: DateTime;

  public Plain: DateTime;

  public S: string;

  @Json()
  public J: unknown;
}

@Connection('sqlite')
@Model('bc_seconds')
class BcSeconds extends ModelBase<BcSeconds> {
  @Primary()
  public Id: number;

  @DateTimeColumn()
  public At: DateTime;
}

function driver(): SqliteOrmDriver {
  return db().Connections.get('sqlite') as SqliteOrmDriver;
}

function compiled(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): ICompilerOutput {
  return query.toDB() as ICompilerOutput;
}

async function inZone<T>(zone: string, fn: () => PromiseLike<T>): Promise<T> {
  const tz = process.env.TZ;
  const system = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const luxonZone = Settings.defaultZone;
  process.env.TZ = zone;
  Settings.defaultZone = zone;
  try {
    return await fn();
  } finally {
    // Deleting TZ alone keeps Node in the last zone; setting it back first resets it.
    process.env.TZ = tz ?? system;
    if (tz === undefined) delete process.env.TZ;
    Settings.defaultZone = luxonZone;
  }
}

const from = () => DateTime.fromISO('2026-01-01T00:00:00Z');
const to = () => DateTime.fromISO('2026-02-01T00:00:00Z');

// Not ISelectQueryBuilder: other files of the package import @spinajs/orm-http, whose augmentation adds filter() to it in
// the one program ts-mocha checks, and a driver's SelectQueryBuilder has none.
type Query = IWhereBuilder<unknown> & IBuilder<unknown>;

/** whereBetween() / whereNotBetween() compile exactly what where(column, 'between' | 'not between') compiles. */
function expectLikeWhere(query: () => Query, column: string, pair: () => unknown[]) {
  expect(compiled(query().whereBetween(column, pair())), `whereBetween ${column}`).to.deep.eq(compiled(query().where(column, 'between', pair())));
  expect(compiled(query().whereNotBetween(column, pair())), `whereNotBetween ${column}`).to.deep.eq(compiled(query().where(column, 'not between', pair())));
}

describe('sqlite whereBetween() and whereNotBetween() convert their bounds as where() does', function () {
  this.timeout(30000);

  before(() => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });

  beforeEach(async () => {
    await DI.resolve(Orm);
    await driver()
      .schema()
      .createTable('bc_text', (table) => {
        table.int('Id').primaryKey();
        table.dateTime('At');
        table.dateTime('Plain');
        table.text('S');
        table.text('J');
      });
    await driver()
      .schema()
      .createTable('bc_seconds', (table) => {
        table.int('Id').primaryKey();
        table.int('At');
      });
    await db().reloadTableInfo();
    // 1 inside the range, 2 after it, 3 before it
    for (const [id, iso] of [
      [1, '2026-01-01T00:30:00Z'],
      [2, '2026-03-01T00:00:00Z'],
      [3, '2025-12-31T23:30:00Z'],
    ] as [number, string][]) {
      await BcText.insert({ Id: id, At: DateTime.fromISO(iso), Plain: DateTime.fromISO(iso), S: String.fromCharCode(96 + id), J: { n: id } });
      await BcSeconds.insert({ Id: id, At: DateTime.fromISO(iso) });
    }
  });

  afterEach(() => {
    DI.clearCache();
  });

  for (const zone of ['UTC', 'Asia/Kolkata']) {
    describe(`in the zone ${zone}`, () => {
      it('converts a DateTime pair on an INTEGER @DateTime column to unix seconds and finds the row', async () => {
        await inZone(zone, async () => {
          expect((await BcSeconds.query().whereBetween('At', [from(), to()])).map((r) => r.Id), 'rows').to.deep.eq([1]);
          expectLikeWhere(() => BcSeconds.query(), 'At', () => [from(), to()]);
          expect(compiled(BcSeconds.query().whereBetween('At', [from(), to()])).bindings).to.deep.eq([1767225600, 1769904000]);
        });
      });

      it('converts a DateTime pair on a text @DateTime column to ISO UTC text', async () => {
        await inZone(zone, async () => {
          expectLikeWhere(() => BcText.query(), 'At', () => [from(), to()]);
          expect(compiled(BcText.query().whereBetween('At', [from(), to()])).bindings).to.deep.eq(['2026-01-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z']);
          expect((await BcText.query().whereBetween('At', [from(), to()])).map((r) => r.Id)).to.deep.eq([1]);
        });
      });

      it('converts a DateTime pair on an undecorated column and on a builder without a model by its class', async () => {
        await inZone(zone, async () => {
          expectLikeWhere(() => BcText.query(), 'Plain', () => [from(), to()]);
          expectLikeWhere(() => driver().select().from('bc_text'), 'At', () => [from(), to()]);
          expect(compiled(driver().select().from('bc_text').whereBetween('At', [from(), to()])).bindings).to.deep.eq(['2026-01-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z']);
        });
      });

      it('converts a Date pair as where() does', async () => {
        await inZone(zone, async () => {
          expectLikeWhere(() => BcText.query(), 'At', () => [from().toJSDate(), to().toJSDate()]);
        });
      });
    });
  }

  it('binds a boolean pair as where() does, with the same rows', async () => {
    expectLikeWhere(() => BcText.query(), 'Id', () => [false, true]);
    expect(compiled(BcText.query().whereBetween('Id', [false, true])).bindings).to.deep.eq([0, 1]);
    expect((await BcText.query().whereBetween('Id', [false, true])).map((r) => r.Id)).to.deep.eq([1]);
  });

  it('keeps a number, a string and a bigint pair byte-identical, with and without a model', () => {
    for (const query of [() => BcText.query(), () => driver().select().from('bc_text')]) {
      expectLikeWhere(query, 'Id', () => [1, 2]);
      expectLikeWhere(query, 'S', () => ['a', 'b']);
      expectLikeWhere(query, 'Id', () => [1n, 2n]);
      expect(compiled(query().whereBetween('Id', [1, 2])).bindings).to.deep.eq([1, 2]);
      expect(compiled(query().whereBetween('S', ['a', 'b'])).bindings).to.deep.eq(['a', 'b']);
      expect(compiled(query().whereBetween('Id', [1n, 2n])).bindings).to.deep.eq([1n, 2n]);
    }
  });

  it('uses no declared converter on a builder without a model', () => {
    expect(compiled(driver().select().from('bc_text').whereBetween('J', ['a', 'b'])).bindings).to.deep.eq(['a', 'b']);
  });

  it('runs a @Json column pair through its declared converter, as where() does', () => {
    expectLikeWhere(() => BcText.query(), 'J', () => [{ n: 1 }, { n: 2 }]);
    expect(compiled(BcText.query().whereBetween('J', [{ n: 1 }, { n: 2 }])).bindings).to.deep.eq(['{"n":1}', '{"n":2}']);
  });

  // Binds null on this base; once the converter refuses an invalid instant (#1336) both throw the same error.
  it('treats an invalid DateTime bound as where() does', () => {
    const outcome = (build: () => Query) => {
      try {
        return compiled(build());
      } catch (err) {
        return `${(err as Error).constructor.name}: ${(err as Error).message}`;
      }
    };

    expect(outcome(() => BcText.query().whereBetween('At', [DateTime.invalid('test'), to()]))).to.deep.eq(outcome(() => BcText.query().where('At', 'between', [DateTime.invalid('test'), to()])));
    expect(outcome(() => BcText.query().whereNotBetween('At', [DateTime.invalid('test'), to()]))).to.deep.eq(outcome(() => BcText.query().where('At', 'not between', [DateTime.invalid('test'), to()])));
  });

  it('qualifies the column with the alias as where() does, set before or after the call', () => {
    const before = BcText.query();
    before.setAlias('a');
    const beforeWhere = BcText.query();
    beforeWhere.setAlias('a');
    expect(compiled(before.whereBetween('At', [from(), to()]))).to.deep.eq(compiled(beforeWhere.where('At', 'between', [from(), to()])));

    const after = BcText.query().whereBetween('At', [from(), to()]);
    after.setAlias('b');
    const afterWhere = BcText.query().where('At', 'between', [from(), to()]);
    afterWhere.setAlias('b');
    expect(compiled(after)).to.deep.eq(compiled(afterWhere));
    expect(compiled(after).expression).to.contain('`b`.`At` BETWEEN ? AND ?');
  });

  it('keeps the converted bounds on a clone of the query', () => {
    const query = BcSeconds.query().whereBetween('At', [from(), to()]);

    expect(compiled(query.clone())).to.deep.eq(compiled(query));
    expect(compiled(query.clone()).bindings).to.deep.eq([1767225600, 1769904000]);
  });
});
