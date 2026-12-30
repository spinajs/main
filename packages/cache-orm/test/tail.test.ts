import 'mocha';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect } from 'chai';
import sinon from 'sinon';
import { DI } from '@spinajs/di';
import { Log } from '@spinajs/log-common';
import { ConnectionState } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { CacheTagLog, CacheTagLog_2026_11_17_00_00_00, TagLogTail } from '../src/index.js';
import type { DbMessageTransport, TagLogConnection } from '../src/index.js';
import { addRuntimeConnection, bootCacheApp, driverNamed, mainDriver, otherTransport, sqlite } from './support/app.js';
import { appendForeign } from './support/log.js';
import { until } from './support/timing.js';

describe('TagLogTail', function () {
  this.timeout(30_000);

  let app: TestApp;
  let transport: DbMessageTransport;
  let got: string[];
  let stop: () => void;

  const listen = (): Promise<() => void> => transport.listen(({ tags }) => got.push(...tags));

  beforeEach(async () => {
    app = await bootCacheApp();
    transport = await otherTransport();
    got = [];
    stop = await listen();
  });

  afterEach(async () => {
    sinon.restore();
    stop();
    await app.dispose();
  });

  it('delivers a row once', async () => {
    await appendForeign(1, 'any:invoice');

    expect(await transport.poll()).to.eq(1);
    expect(got).to.deep.eq(['any:invoice']);
    expect(await transport.poll()).to.eq(0);
  });

  it('delivers a lower sequence that commits late on the next poll', async () => {
    await appendForeign(1, 'a');
    await appendForeign(3, 'c');
    await transport.poll();
    await appendForeign(2, 'b');
    await transport.poll();

    expect(got).to.deep.eq(['a', 'c', 'b']);
  });

  it('gives a missing sequence up after the lag window', async () => {
    await appendForeign(1, 'a');
    await appendForeign(3, 'c');
    await transport.poll();
    sinon.useFakeTimers({ now: Date.now() + 30_001, toFake: ['Date'] });
    await transport.poll();
    await appendForeign(2, 'b');
    await transport.poll();

    expect(got).to.deep.eq(['a', 'c']);
  });

  it('starts after the rows created before the lag window', async () => {
    await appendForeign(1, 'old', Date.now() - 60_000);
    await appendForeign(2, 'recent');
    await transport.poll();

    expect(got).to.deep.eq(['recent']);
  });

  it('delivers what was appended since it started, also when the first poll comes after the lag window', async () => {
    await appendForeign(1, 'since the start');
    sinon.useFakeTimers({ now: Date.now() + 60_000, toFake: ['Date'] });
    await transport.poll();

    expect(got).to.deep.eq(['since the start']);
  });

  it('counts the lag window from its start, however long ago it was built', async () => {
    stop();
    await appendForeign(1, 'before');
    sinon.useFakeTimers({ now: Date.now() + 60_000, toFake: ['Date'] });
    stop = await listen();
    await appendForeign(2, 'after');
    await transport.poll();

    expect(got).to.deep.eq(['after']);
  });

  it('goes on where it stopped when it is started again', async () => {
    await appendForeign(1, 'a');
    await transport.poll();
    stop();
    await appendForeign(2, 'b');
    stop = await listen();
    await transport.poll();

    expect(got).to.deep.eq(['a', 'b']);
  });

  it('reads the log of every connection with a cacheable model', async () => {
    await appendForeign(1, 'any:invoice');
    await appendForeign(1, 'any:report', Date.now(), driverNamed('reports'));
    await transport.poll();

    expect([...got].sort()).to.deep.eq(['any:invoice', 'any:report']);
  });

  it('reads the log of an open connection no cacheable model declares (a ConnectionRouter may send writes there)', async () => {
    await app.dispose();
    app = await bootCacheApp({ db: { DefaultConnection: 'main', Connections: [sqlite('main'), sqlite('archive')] } });
    await new CacheTagLog_2026_11_17_00_00_00().up(driverNamed('archive'));
    await appendForeign(1, 'any:invoice', Date.now(), driverNamed('archive'));
    await transport.poll();

    expect(got).to.deep.eq(['any:invoice']);
  });

  it('leaves a connection added at run time closed', async () => {
    const tenant = addRuntimeConnection('main@acme');
    await transport.poll();

    expect(tenant.Lifecycle.State).to.eq(ConnectionState.Disconnected);
  });

  it('reads and prunes a connection added at run time that cache.orm.tagLog.connection names', async () => {
    await app.dispose();
    app = await bootCacheApp({ cache: { orm: { tagLog: { pollMs: 3_600_000, connection: 'main@acme' } } } });
    const tenant = addRuntimeConnection('main@acme');
    await new CacheTagLog_2026_11_17_00_00_00().up(tenant);
    await appendForeign(1, 'any:invoice', Date.now(), tenant);
    await transport.poll();
    await appendForeign(2, 'old', 0, tenant);

    expect(got).to.deep.eq(['any:invoice']);
    expect(await DI.resolve(CacheTagLog).prune()).to.eq(1);
  });

  it('reads on in one poll while a batch comes back full, ten batches at most, and the rest with the next poll', async () => {
    await app.dispose();
    app = await bootCacheApp({ cache: { orm: { tagLog: { pollMs: 3_600_000, batch: 2 } } } });
    const inBatches = await otherTransport();
    const leave = await inBatches.listen(() => undefined);
    try {
      for (let seq = 1; seq <= 5; seq += 1) await appendForeign(seq, `row ${seq}`);
      expect(await inBatches.poll()).to.eq(5);
      for (let seq = 6; seq <= 26; seq += 1) await appendForeign(seq, `row ${seq}`);

      expect([await inBatches.poll(), await inBatches.poll()]).to.deep.eq([20, 1]);
    } finally {
      leave();
    }
  });

  it('warns once when a write reaches an open connection without the log, after the tail read it quietly', async () => {
    await app.dispose();
    app = await bootCacheApp({ db: { DefaultConnection: 'main', Connections: [sqlite('main'), sqlite('archive')] } });
    await transport.poll();
    const archive = transport.on(driverNamed('archive'));
    const warn = sinon.spy(DI.resolve(Log, ['cache']), 'warn');
    try {
      await archive.send({ origin: 'here', tags: ['any:invoice'] });
      await archive.send({ origin: 'here', tags: ['any:invoice'] });

      const missing = warn.getCalls().filter((call) => String(call.args[1]).includes('cache_tag_log is missing on connection archive'));
      expect(missing).to.have.length(1);
    } finally {
      warn.restore();
    }
  });

  it('lets the process end while it polls', async function () {
    this.timeout(60_000);
    const script = fileURLToPath(new URL('./support/read-and-end.ts', import.meta.url));
    const { stdout } = await promisify(execFile)(process.execPath, [...process.execArgv, script], { timeout: 30_000 });

    expect(stdout).to.include('polling');
  });

  it('polls until it is stopped, outside the transaction that started it', async () => {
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
      tail.start(() => undefined);
      await until(() => inTransaction.length > 0);
    });
    await until(() => inTransaction.length > 1);
    tail.stop();
    const polls = inTransaction.length;
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(inTransaction).to.have.length(polls);
    expect(inTransaction.every((inside) => !inside)).to.eq(true);
  });
});
