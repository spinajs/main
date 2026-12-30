import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { InvalidArgument } from '@spinajs/exceptions';
import { ConnectionState } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { pruneTagLog } from '../src/index.js';
import { TAG_LOG_RETENTION_SCHEDULE, TagLogRetentionTask } from '../src/scheduler.js';
import { addRuntimeConnection, bootCacheApp, driverNamed } from './support/app.js';
import { appendForeign, logRows } from './support/log.js';

chai.use(chaiAsPromised);
const expect = chai.expect;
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

    expect(await pruneTagLog()).to.eq(2);
    expect((await logRows()).map((row) => row.tag)).to.deep.eq(['new']);
    expect(await logRows(driverNamed('reports'))).to.deep.eq([]);
  });

  it('leaves a connection added at run time closed', async () => {
    app = await bootCacheApp();
    const tenant = addRuntimeConnection('main@acme');
    await appendForeign(1, 'old', Date.now() - 25 * HOUR);

    expect(await pruneTagLog()).to.eq(1);
    expect(tenant.Lifecycle.State).to.eq(ConnectionState.Disconnected);
  });

  it('the scheduled task prunes with the configured retention and reports the count', async () => {
    app = await bootCacheApp({ cache: { orm: { tagLog: { retentionHours: 1 } } } });
    await appendForeign(1, 'old', Date.now() - 2 * HOUR);
    const results: unknown[] = [];
    const out = await new TagLogRetentionTask().execute({ result: (r: unknown) => results.push(r) } as never);

    expect(TAG_LOG_RETENTION_SCHEDULE).to.eq('cache.orm.tagLog.retention');
    expect(out).to.deep.eq({ deleted: 1, retentionHours: 1 });
    expect(results).to.deep.eq([out]);
  });

  it('refuses a retention below one hour', async () => {
    app = await bootCacheApp();

    await expect(pruneTagLog(0)).to.be.rejectedWith(InvalidArgument, 'pruneTagLog: retentionHours must be a whole number of hours, at least 1, got 0');
  });
});
