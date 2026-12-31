import { expect } from 'chai';
import 'mocha';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Log } from '@spinajs/log-common';
import { InProcessTransport, MessageTransport } from '@spinajs/message-bus';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { GuardedStore } from '../src/guarded-store.js';
import { CacheConfigError, CacheService, CacheStore, MemoryCacheStore } from '../src/index.js';
import type { CacheStoreRead } from '../src/index.js';

/** Every call fails, so every call has something to log. */
class DownStore extends MemoryCacheStore {
  public async get(): Promise<CacheStoreRead | undefined> {
    throw new Error('store down');
  }

  public async bump(): Promise<void> {
    throw new Error('store down');
  }

  public async clearLocal(): Promise<void> {
    throw new Error('store down');
  }
}

class RefusingTransport extends InProcessTransport {
  public override async send(): Promise<void> {
    throw new Error('wire down');
  }
}

/** The names of the loggers that failed. */
let refused: string[] = [];

class UnwritableLog extends Log {
  constructor(name: string) {
    super();
    this.Name = name;
  }

  public warn(): void {
    refused.push(this.Name);
    throw new Error('the log filter failed');
  }

  public trace(): void {}
  public debug(): void {}
  public info(): void {}
  public success(): void {}
  public error(): void {}
  public fatal(): void {}
  public security(): void {}

  public write(): Promise<PromiseSettledResult<void>[]> {
    return Promise.resolve([]);
  }
}

const FAILING_LOGS = {
  // A log rule that names an unknown target fails here.
  'when the logger is resolved': (_container: IContainer, name: string): Log => {
    refused.push(name);
    throw new Error('no such log target');
  },
  // A filter of the logger fails here.
  'when the line is written': (_container: IContainer, name: string): Log => new UnwritableLog(name),
};

for (const [moment, failingLog] of Object.entries(FAILING_LOGS)) {
  describe(`a log line that fails ${moment}`, () => {
    let app: TestApp;

    before(() => Log.clearLoggers());

    beforeEach(async () => {
      refused = [];
      DI.register(failingLog).as(Log);
      app = await createTestApp({
        scope: 'child',
        config: {
          cache: {
            ttlJitter: 0,
            caches: {
              down: { store: DownStore.name },
              tiered: { store: 'TieredCacheStore', lower: DownStore.name },
              missing: { store: 'NoSuchStore' },
            },
          },
        },
        register: (container) => {
          container.register(DownStore).as(CacheStore);
          container.register(RefusingTransport).as(MessageTransport);
        },
      });
    });

    afterEach(async () => {
      await app.dispose();
      DI.unregister(failingLog);
      await Log.clearLoggers();
    });

    for (const name of ['down', 'tiered']) {
      it(`leaves a failing store a miss (${name})`, async () => {
        const service = await app.resolve(CacheService);

        expect(await service.cache(name).wrap('k', { ttl: '1m' }, async () => 7)).to.eq(7);
        expect(refused).to.include('cache');
      });
    }

    it('does not fail an invalidation that a store, a missing store and the bus refuse', async () => {
      const service = await app.resolve(CacheService);

      await service.invalidate(['t']);

      expect(refused.length).to.be.at.least(4);
    });

    // A process that never imports the package of a store would else write this line on every invalidation.
    it('says once that a store cannot be built here, however many bumps come', async () => {
      const settings = { name: 'missing', maxTtlMs: 60_000, breakerFailures: 2, breakerResetMs: 1000 };
      const guarded = new GuardedStore(() => Promise.reject(new CacheConfigError('no such store')), settings, 'cache missing');
      refused = [];

      for (let i = 0; i < 2; i += 1) await guarded.bump(['t'], { cache: 'missing' });

      expect(refused).to.deep.eq(['cache']);
    });

    it('does not fail clearLocal()', async () => {
      const service = await app.resolve(CacheService);
      await service.cache('down').get('k');

      await service.clearLocal();
    });
  });
}
