/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable prettier/prettier */
import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { DI, Bootstrapper } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Orm, SelectQueryBuilder } from '@spinajs/orm';
import { Perf, PerfSink, IPerfMetric } from '@spinajs/log-common';
import { SqliteOrmDriver } from './../src/index.js';
import { ConnectionConf, migrations } from './common.js';
import { TestMigration_2022_02_08_01_13_00 } from './migrations/TestMigration_2022_02_08_01_13_00.js';
import '@spinajs/log';

class RecordingSink extends PerfSink {
  public metrics: IPerfMetric[] = [];
  public collect(m: IPerfMetric): void {
    this.metrics.push(m);
  }
}

function db() {
  return DI.get(Orm)!;
}

async function boot(): Promise<RecordingSink> {
  DI.clearCache();

  DI.register(ConnectionConf).as(Configuration);
  DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  DI.register(RecordingSink).as(PerfSink);

  const bootstrappers = await DI.resolve(Array.ofType(Bootstrapper));
  for (const b of bootstrappers) {
    await b.bootstrap();
  }

  await DI.resolve(Orm);

  const sink = (DI.resolve(Array.ofType(PerfSink)) as PerfSink[]).find((s) => s instanceof RecordingSink) as RecordingSink;
  Perf.refreshSinks();

  await (await migrations()).up();
  await db().reloadTableInfo();

  return sink;
}

const RUNS = 2000;

function spansOf(sink: RecordingSink): IPerfMetric[] {
  return sink.metrics.filter((m) => m.name === 'orm.query');
}

describe('orm-sqlite emits exactly one orm.query span per query', () => {
  let sink: RecordingSink;

  beforeEach(async () => {
    sink = await boot();
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('produces one ( and only one ) orm.query span for a raw select', async () => {
    // reference the decorated migration class so its `@Migration('sqlite')` side-effect
    // (registration into DI's `__migrations__`) runs, and TS doesn't flag the import as unused.
    expect(TestMigration_2022_02_08_01_13_00.prototype.up).to.be.a('function');

    sink.metrics.length = 0;

    await db().Connections.get('sqlite')!.select().from('user');

    const spans = spansOf(sink);
    // exactly one — NOT two ( which is what a leftover per-driver Log.write would cause )
    expect(spans).to.have.length(1);
  });

  it('produces one ( and only one ) orm.query span even when the query fails', async () => {
    sink.metrics.length = 0;

    let threw = false;
    try {
      await db().Connections.get('sqlite')!.select().from('table_that_does_not_exist');
    } catch {
      threw = true;
    }

    expect(threw).to.eq(true);

    const spans = spansOf(sink);
    expect(spans).to.have.length(1);
    expect(spans[0].error).to.not.be.undefined;
  });
});

describe('orm-sqlite query cost with no result cache registered', () => {
  let sink: RecordingSink;

  beforeEach(async () => {
    sink = await boot();
  });

  afterEach(() => {
    sinon.restore();
    DI.clearCache();
  });

  it('compiles a select once and runs it once', async () => {
    const compile = sinon.spy(SelectQueryBuilder.prototype, 'toDB');
    sink.metrics.length = 0;

    await db().Connections.get('sqlite')!.select().from('user').where('Id', 1);

    expect(compile.callCount).to.eq(1);
    expect(spansOf(sink)).to.have.length(1);
  });

  it(`times ${RUNS} selects`, async () => {
    const driver = db().Connections.get('sqlite')!;
    sink.metrics.length = 0;

    const started = performance.now();
    for (let i = 0; i < RUNS; i++) {
      await driver.select().from('user').where('Id', i);
    }
    const elapsed = performance.now() - started;

    const spans = spansOf(sink);
    expect(spans).to.have.length(RUNS);
    const inDriver = spans.reduce((sum, m) => sum + (m.durationMs ?? 0), 0);
    console.log(`select x${RUNS}: ${((elapsed / RUNS) * 1000).toFixed(1)} us each, ${((inDriver / RUNS) * 1000).toFixed(1)} us of it in the driver`);
  });

  it(`times ${RUNS} inserts`, async () => {
    const driver = db().Connections.get('sqlite')!;
    sink.metrics.length = 0;

    const started = performance.now();
    for (let i = 0; i < RUNS; i++) {
      await driver.insert().into('test_owned').values({ owner_id: i, Val: 'x' });
    }
    const elapsed = performance.now() - started;

    expect(spansOf(sink)).to.have.length(RUNS);
    console.log(`insert x${RUNS}: ${((elapsed / RUNS) * 1000).toFixed(1)} us each`);
  });
});
