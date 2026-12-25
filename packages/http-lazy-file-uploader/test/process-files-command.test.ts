import 'mocha';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect } from 'chai';
import sinon from 'sinon';
import { Cli } from '@spinajs/cli';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { FsBootstrapper } from '@spinajs/fs';
import { DefaultQueueService } from '@spinajs/queue';
import { LazyUploadJob } from '../src/index.js';

let dir: string;

class WorkerConfiguration extends FrameworkConfiguration {
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): unknown {
    return {
      system: { dirs: { cli: [resolve(process.cwd(), 'src', 'cli')] } },
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
      fs: {
        defaultProvider: 'uploads',
        providers: ['uploads', 'invoices'].map((name) => ({ service: 'fsNative', name, basePath: join(dir, name) })),
      },
      queue: { default: 'none', routing: {}, connections: [{ name: 'none', service: 'BlackHoleQueueClient' }] },
    };
  }
}

describe('fs-lazy:process run by the CLI', () => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fs-lazy-'));
    mkdirSync(join(dir, 'uploads'));
    writeFileSync(join(dir, 'uploads', 'f.txt'), 'content');
    DI.clearCache();
    // The bin runs the bootstrappers before the command.
    DI.resolve(FsBootstrapper).bootstrap();
    DI.register(WorkerConfiguration).as(Configuration);
    DI.register(() => ['node', 'script.js', 'fs-lazy:process']).as('__cli_argv_provider__');
  });

  afterEach(async () => {
    sinon.restore();
    await DI.dispose();
    DI.unregister(WorkerConfiguration);
    rmSync(dir, { recursive: true, force: true });
  });

  it('copies the file of a delivered job', async () => {
    // Delivers one job without the queue_jobs row, which needs a database.
    const consume = sinon.stub(DefaultQueueService.prototype, 'consume').callsFake(async () => {
      const job = DI.resolve(LazyUploadJob);
      Object.assign(job, { SourceFilesystem: 'uploads', ToFilesystem: 'invoices', Path: 'f.txt', DeleteAfterUpload: true });
      await job.execute(async () => {});
    });

    const run = (async () => DI.resolve(Cli))();
    await Promise.race([
      run,
      (async () => {
        while (!existsSync(join(dir, 'invoices', 'f.txt')) || existsSync(join(dir, 'uploads', 'f.txt'))) await sleep(10);
        await sleep(50);
      })(),
    ]);
    process.emit('SIGTERM', 'SIGTERM');
    await run;

    expect(consume.calledOnceWith(LazyUploadJob)).to.eq(true);
    expect(existsSync(join(dir, 'invoices', 'f.txt'))).to.eq(true);
  });
});
