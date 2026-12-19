import 'mocha';
import { expect } from 'chai';
import { AsyncService, DI, type IContainer } from '@spinajs/di';
import { Log } from '@spinajs/log-common';
import { createTestApp, disposeTestApps } from '@spinajs/testing';
import { MemoryTarget } from '../src/index.js';

const MEMORY = {
  logger: {
    targets: [{ name: 'Memory', type: 'MemoryTarget', layout: '{message}', limit: 50 }],
    rules: [{ name: '*', level: 'trace', target: 'Memory' }],
  },
};

const sharedLog = (container: IContainer): Log => container.resolve(Log, ['shared']);

const messagesOf = (target: MemoryTarget | null): unknown[] =>
  (target?.getRecords() ?? []).filter((r) => r.Variables.logger === 'shared').map((r) => r.Variables.message);

describe('loggers of a disposed test app', () => {
  afterEach(disposeTestApps);

  it('a logger of a name the root app before made writes to the targets of the next root app', async () => {
    const first = await createTestApp({ config: MEMORY });
    sharedLog(first.container).info('in the first app');
    const firstTarget = first.container.get(MemoryTarget);
    await first.dispose();

    const second = await createTestApp({ config: MEMORY });
    sharedLog(second.container).info('in the second app');
    const secondTarget = second.container.get(MemoryTarget);

    expect(secondTarget).to.be.instanceOf(MemoryTarget).and.not.eq(firstTarget);
    expect([messagesOf(firstTarget), messagesOf(secondTarget)]).to.deep.eq([['in the first app'], ['in the second app']]);
  });

  // Without a Configuration in root a child app's loggers are internal logger proxies, cached process-wide as well.
  it('a logger a child app made is not handed to the next child app', async () => {
    const first = await createTestApp({ config: MEMORY, scope: 'child' });
    const firstLog = sharedLog(first.container);
    await first.dispose();

    const second = await createTestApp({ config: MEMORY, scope: 'child' });

    expect(sharedLog(second.container)).to.not.eq(firstLog);
  });

  it('keeps the loggers while a sibling child app is still live', async () => {
    const live = await createTestApp({ config: MEMORY, scope: 'child' });
    const liveLog = sharedLog(live.container);
    const sibling = await createTestApp({ config: MEMORY, scope: 'child' });
    await sibling.dispose();

    expect(sharedLog(live.container)).to.eq(liveLog);
  });

  it('keeps the loggers of a live child app while a root app is disposed, and drops them with the child', async () => {
    const child = await createTestApp({ config: MEMORY, scope: 'child' });
    const childLog = sharedLog(child.container);
    const root = await createTestApp({ config: MEMORY });
    // another name: a real 'shared' logger in Log.Loggers would shadow the child's proxy
    root.container.resolve(Log, ['made-under-root']).info('in the root app');
    await root.dispose();

    expect(sharedLog(child.container)).to.eq(childLog);

    await child.dispose();
    const next = await createTestApp({ config: MEMORY });
    next.container.resolve(Log, ['made-under-root']).info('in the next app');
    const made = (next.container.get(MemoryTarget)?.getRecords() ?? []).filter((r) => r.Variables.logger === 'made-under-root');
    expect(made.map((r) => r.Variables.message)).to.deep.eq(['in the next app']);
  });

  it('a logger a failed boot made writes to the targets of the next app', async () => {
    class FailsAfterLogging {
      constructor() {
        DI.resolve(Log, ['shared']).info('in the failed boot');
        throw new Error('boot fails on purpose');
      }
    }
    const failed = await createTestApp({ config: MEMORY, resolve: [FailsAfterLogging] }).then(
      () => undefined,
      (err: Error) => err.message,
    );
    expect(failed).to.eq('boot fails on purpose');

    const next = await createTestApp({ config: MEMORY });
    sharedLog(next.container).info('in the next app');

    expect(messagesOf(next.container.get(MemoryTarget))).to.deep.eq(['in the next app']);
  });

  it('drops a logger the app teardown created', async () => {
    class LogsOnDispose extends AsyncService {
      public async dispose(): Promise<void> {
        DI.resolve(Log, ['teardown']).info('disposing');
      }
    }
    const app = await createTestApp({ config: MEMORY, resolve: [LogsOnDispose] });
    await app.dispose();

    expect(Log.Loggers.has('teardown')).to.eq(false);
  });
});
