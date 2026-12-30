import 'mocha';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect } from 'chai';
import { ConnectionState } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { CacheTagLog } from '../src/index.js';
import { TAG_LOG_RETENTION_SCHEDULE, TagLogRetentionTask } from '../src/scheduler.js';
import { addRuntimeConnection, bootCacheApp, driverNamed } from './support/app.js';
import { appendForeign, logRows } from './support/log.js';

const HOUR = 3_600_000;

describe('tag log retention', function () {
  this.timeout(30_000);

  let app: TestApp;

  afterEach(() => app.dispose());

  it('deletes the rows older than the retention on every log connection', async () => {
    app = await bootCacheApp();
    await appendForeign(1, 'old', Date.now() - 25 * HOUR);
    await appendForeign(2, 'new');
    await appendForeign(1, 'old', Date.now() - 25 * HOUR, driverNamed('reports'));

    expect(await (await app.resolve(CacheTagLog)).prune()).to.eq(2);
    expect((await logRows()).map((row) => row.tag)).to.deep.eq(['new']);
    expect(await logRows(driverNamed('reports'))).to.deep.eq([]);
  });

  it('leaves a connection added at run time closed', async () => {
    app = await bootCacheApp();
    const tenant = addRuntimeConnection('main@acme');
    await appendForeign(1, 'old', Date.now() - 25 * HOUR);

    expect(await (await app.resolve(CacheTagLog)).prune()).to.eq(1);
    expect(tenant.Lifecycle.State).to.eq(ConnectionState.Disconnected);
  });

  it('has its settings in a process that imports only the scheduler entry point', async function () {
    this.timeout(60000);
    const script = fileURLToPath(new URL('./support/scheduler-only.ts', import.meta.url));
    const { stdout } = await promisify(execFile)(process.execPath, [...process.execArgv, script]);

    expect(stdout).to.match(/settings=.*"retentionHours":24/);
  });

  it('the scheduled task prunes with the configured retention and reports the count', async () => {
    app = await bootCacheApp({ cache: { orm: { tagLog: { retentionHours: 1 } } } });
    await appendForeign(1, 'old', Date.now() - 2 * HOUR);
    const results: unknown[] = [];
    const out = await (await app.resolve(TagLogRetentionTask)).execute({ result: (r: unknown) => results.push(r) } as never);

    expect(TAG_LOG_RETENTION_SCHEDULE).to.eq('cache.orm.tagLog.retention');
    expect(out).to.deep.eq({ deleted: 1, retentionHours: 1 });
    expect(results).to.deep.eq([out]);
  });
});
