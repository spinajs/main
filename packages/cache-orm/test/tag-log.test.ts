import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import type { TestApp } from '@spinajs/testing';
import { CACHE_TAG_LOG_TABLE, CacheTagLog, CacheTagLog_2026_11_17_00_00_00 } from '../src/index.js';
import { addRuntimeConnection, bootCacheApp, driverNamed, mainDriver, sqlite } from './support/app.js';

describe('CacheTagLog', function () {
  this.timeout(30_000);

  let app: TestApp;

  const log = (): CacheTagLog => DI.resolve(CacheTagLog);

  afterEach(() => app.dispose());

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
});
