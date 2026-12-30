import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { DI } from '@spinajs/di';
import { Log } from '@spinajs/log-common';
import { ConnectionState } from '@spinajs/orm';
import { stampBumps } from '@spinajs/cache';
import type { TestApp } from '@spinajs/testing';
import { CacheTagLog, CacheTagLog_2026_11_17_00_00_00, TagLogTail } from '../src/index.js';
import type { DbTagBus, TagLogConnection } from '../src/index.js';
import { addRuntimeConnection, bootCacheApp, driverNamed, mainDriver, otherProcess, sqlite } from './support/app.js';
import { appendForeign } from './support/log.js';
import { until } from './support/timing.js';

describe('DbTagBus: the tail', function () {
  this.timeout(30_000);

  let app: TestApp;
  let bus: DbTagBus;
  let got: string[];
  let stop: () => void;

  beforeEach(async () => {
    app = await bootCacheApp();
    bus = otherProcess();
    got = [];
    stop = bus.subscribe((bumps) => got.push(...bumps.map((bump) => bump.tag)));
  });

  afterEach(async () => {
    sinon.restore();
    stop();
    await app.dispose();
  });

  it('delivers what other processes appended, and never its own rows', async () => {
    await appendForeign(1, 'any:invoice');
    await bus.publishIn(mainDriver(), stampBumps(['any:customer']));
    got.length = 0;

    expect(await bus.poll()).to.eq(1);
    expect(got).to.deep.eq(['any:invoice']);
    expect(await bus.poll()).to.eq(0);
  });

  it('delivers a lower sequence that commits late on the next poll', async () => {
    await appendForeign(1, 'a');
    await appendForeign(3, 'c');
    await bus.poll();
    await appendForeign(2, 'b');
    await bus.poll();

    expect(got).to.deep.eq(['a', 'c', 'b']);
  });

  it('gives a missing sequence up after the lag window', async () => {
    await appendForeign(1, 'a');
    await appendForeign(3, 'c');
    await bus.poll();
    sinon.useFakeTimers({ now: Date.now() + 30_001, toFake: ['Date'] });
    await bus.poll();
    await appendForeign(2, 'b');
    await bus.poll();

    expect(got).to.deep.eq(['a', 'c']);
  });

  it('starts after the rows created before the lag window', async () => {
    await appendForeign(1, 'old', Date.now() - 60_000);
    await appendForeign(2, 'recent');
    await bus.poll();

    expect(got).to.deep.eq(['recent']);
  });

  it('delivers what was appended since it started, also when the first poll comes after the lag window', async () => {
    await appendForeign(1, 'since the start');
    sinon.useFakeTimers({ now: Date.now() + 60_000, toFake: ['Date'] });
    const second = bus.subscribe(() => undefined);
    await bus.poll();
    second();

    expect(got).to.deep.eq(['since the start']);
  });

  it('counts the lag window from its start, however long ago it was built', async () => {
    stop();
    await appendForeign(1, 'before');
    sinon.useFakeTimers({ now: Date.now() + 60_000, toFake: ['Date'] });
    stop = bus.subscribe((bumps) => got.push(...bumps.map((bump) => bump.tag)));
    await appendForeign(2, 'after');
    await bus.poll();

    expect(got).to.deep.eq(['after']);
  });

  it('goes on where it stopped when somebody subscribes again', async () => {
    await appendForeign(1, 'a');
    await bus.poll();
    stop();
    await appendForeign(2, 'b');
    stop = bus.subscribe((bumps) => got.push(...bumps.map((bump) => bump.tag)));
    await bus.poll();

    expect(got).to.deep.eq(['a', 'b']);
  });

  it('reads the log of every connection with a cacheable model', async () => {
    await appendForeign(1, 'any:invoice');
    await appendForeign(1, 'any:report', Date.now(), driverNamed('reports'));
    await bus.poll();

    expect([...got].sort()).to.deep.eq(['any:invoice', 'any:report']);
  });

  it('reads the log of an open connection no cacheable model declares (a ConnectionRouter may send writes there)', async () => {
    await app.dispose();
    app = await bootCacheApp({ db: { DefaultConnection: 'main', Connections: [sqlite('main'), sqlite('archive')] } });
    await new CacheTagLog_2026_11_17_00_00_00().up(driverNamed('archive'));
    await appendForeign(1, 'any:invoice', Date.now(), driverNamed('archive'));
    await bus.poll();

    expect(got).to.deep.eq(['any:invoice']);
  });

  it('leaves a connection added at run time closed', async () => {
    const tenant = addRuntimeConnection('main@acme');
    await bus.poll();

    expect(tenant.Lifecycle.State).to.eq(ConnectionState.Disconnected);
  });

  it('warns once when a write reaches an open connection without the log, after the tail read it quietly', async () => {
    await app.dispose();
    app = await bootCacheApp({ db: { DefaultConnection: 'main', Connections: [sqlite('main'), sqlite('archive')] } });
    await bus.poll();
    const warn = sinon.spy(DI.resolve(Log, ['cache']), 'warn');
    try {
      await bus.publishIn(driverNamed('archive'), stampBumps(['any:invoice']));
      await bus.publishIn(driverNamed('archive'), stampBumps(['any:invoice']));

      const missing = warn.getCalls().filter((call) => String(call.args[1]).includes('cache_tag_log is missing on connection archive'));
      expect(missing).to.have.length(1);
    } finally {
      warn.restore();
    }
  });

  it('polls only while somebody subscribes', () => {
    expect(bus.Polling).to.eq(true);
    const second = bus.subscribe(() => undefined);
    stop();
    stop = () => undefined;
    expect(bus.Polling).to.eq(true);
    second();

    expect(bus.Polling).to.eq(false);
  });

  it('polls outside the transaction that started it', async () => {
    stop();
    stop = () => undefined;
    await app.dispose();
    app = await bootCacheApp({ cache: { orm: { tagLog: { pollMs: 20 } } } });
    const inTransaction: boolean[] = [];
    class ProbeLog extends CacheTagLog {
      public connections(): TagLogConnection[] {
        inTransaction.push(mainDriver().Transactions.Current !== undefined);
        return [];
      }
    }
    const container = DI.child();
    container.register(ProbeLog).as(CacheTagLog);
    const tail = container.resolve(TagLogTail);
    await mainDriver().transaction(async () => {
      tail.start(() => 0);
      await until(() => inTransaction.length > 0);
    });
    await until(() => inTransaction.length > 1);
    tail.stop();

    expect(inTransaction.every((inside) => !inside)).to.eq(true);
  });
});
