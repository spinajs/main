import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import type { TestApp } from '@spinajs/testing';
import { CACHE_TAG_LOG_TABLE, CacheTagLog, CacheTagLog_2026_11_17_00_00_00 } from '../src/index.js';
import { bootCacheApp, driverNamed, mainDriver } from './support/app.js';

describe('CacheTagLog', function () {
  this.timeout(30_000);

  let app: TestApp;

  const log = (): CacheTagLog => DI.resolve(CacheTagLog);

  afterEach(() => app.dispose());

  it('takes the connection that cache.orm.tagLog.connection names', async () => {
    app = await bootCacheApp({ cache: { orm: { tagLog: { pollMs: 3_600_000, connection: 'reports' } } } });

    expect(log().connection()).to.eq(driverNamed('reports'));
  });

  it('knows the table at once when the migration has created it, inside the poll interval', async () => {
    app = await bootCacheApp();
    await mainDriver().schema().dropTable(CACHE_TAG_LOG_TABLE);
    log().created();
    expect(await log().ready(mainDriver())).to.eq(false);
    await new CacheTagLog_2026_11_17_00_00_00().up(mainDriver());

    expect(await log().ready(mainDriver())).to.eq(true);
  });
});
