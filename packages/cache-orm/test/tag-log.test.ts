import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { CACHE_METRICS, CacheService, cache } from '@spinajs/cache';
import { DI } from '@spinajs/di';
import { Log, Perf } from '@spinajs/log-common';
import type { TestApp } from '@spinajs/testing';
import { CacheTagLog, CacheTagLog_2026_11_17_00_00_00 } from '../src/index.js';
import { CACHE_TAG_LOG_TABLE } from '../src/tag-log.js';
import { addRuntimeConnection, bootCacheApp, driverNamed, mainDriver, sqlite } from './support/app.js';
import { logRows } from './support/log.js';
import { Customer } from './support/models.js';

describe('CacheTagLog', function () {
  this.timeout(30_000);

  let app: TestApp;

  const log = (): CacheTagLog => DI.resolve(CacheTagLog);

  /** An invalidation outside a write: what the bus delivered here, whether it was counted, and the errors logged. */
  async function invalidated(): Promise<{ seen: string[]; counted: boolean; logged: string[] }> {
    const { bus } = await app.resolve(CacheService);
    const seen: string[] = [];
    const stop = bus.subscribe((bumps) => seen.push(...bumps.map((bump) => bump.tag)));
    const count = sinon.spy(Perf, 'count');
    const warn = sinon.spy(DI.resolve(Log, ['cache']), 'warn');
    await cache().invalidate(['report:totals']);
    stop();
    const logged = warn.getCalls().map((call) => String((call.args[0] as { error?: unknown }).error));
    return { seen, counted: count.calledWithMatch(CACHE_METRICS.error, 1, { op: 'publish' }), logged };
  }

  afterEach(async () => {
    sinon.restore();
    await app.dispose();
  });

  it('lists the declared connections first, then the others opened at boot', async () => {
    app = await bootCacheApp({
      db: { DefaultConnection: 'main', Connections: [sqlite('archive'), sqlite('main'), sqlite('reports')] },
      cache: { orm: { tagLog: { pollMs: 3_600_000, connection: 'reports' } } },
    });
    addRuntimeConnection('main@acme');

    expect(log().connection()).to.eq(driverNamed('reports'));
    expect(log().connections().map(({ driver, declared }) => [driver.Options.Name, declared])).to.deep.eq([
      ['reports', true],
      ['main', true],
      ['archive', false],
    ]);
  });

  it('knows the table at once when the migration has created it, inside the poll interval', async () => {
    app = await bootCacheApp();
    await mainDriver().schema().dropTable(CACHE_TAG_LOG_TABLE);
    log().created();
    expect(await log().ready(mainDriver())).to.eq(false);
    await new CacheTagLog_2026_11_17_00_00_00().up(mainDriver());

    expect(await log().ready(mainDriver())).to.eq(true);
  });

  it('reports an invalidation outside a write when no connection has the configured name, with the known names', async () => {
    app = await bootCacheApp({ cache: { orm: { tagLog: { pollMs: 3_600_000, connection: 'mian' } } } });
    const { seen, counted, logged } = await invalidated();

    expect(seen).to.deep.eq(['report:totals']);
    expect(counted).to.eq(true);
    expect(logged).to.have.length(1);
    expect(logged[0]).to.include("cache.orm.tagLog.connection names 'mian'").and.to.include('main, reports, default');
  });

  it('reports the shipped name when the application has no default connection', async () => {
    app = await bootCacheApp({ db: { Connections: [sqlite('main'), sqlite('reports')] } });
    const { counted, logged } = await invalidated();

    expect(counted).to.eq(true);
    expect(logged[0]).to.include("names 'default'");
  });

  it('logs the tags of a write on its own connection when the configured name is unknown', async () => {
    app = await bootCacheApp({ cache: { orm: { tagLog: { pollMs: 3_600_000, connection: 'mian' } } } });
    const before = (await logRows()).length;
    await mainDriver().transaction(async () => {
      await Customer.insert({ Id: 1, Name: 'ann' });
    });
    await Customer.update({ Name: 'x' }).where('Id', 1);

    const tags = (await logRows()).slice(before).map((row) => row.tag);
    expect(tags).to.deep.eq(['row:customer:1', 'any:customer', 'row:customer:1', 'any:customer']);
  });

  it('asks for no log connection when another bus is configured', async () => {
    app = await bootCacheApp({ cache: { bus: 'InProcessTagBus', orm: { tagLog: { connection: 'mian' } } } });

    expect(await invalidated()).to.deep.eq({ seen: ['report:totals'], counted: false, logged: [] });
  });
});
