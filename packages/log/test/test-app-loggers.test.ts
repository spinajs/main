import 'mocha';
import { expect } from 'chai';
import type { IContainer } from '@spinajs/di';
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

  it('keeps the loggers of a live child app while a root app is disposed', async () => {
    const child = await createTestApp({ config: MEMORY, scope: 'child' });
    const childLog = sharedLog(child.container);
    const root = await createTestApp({ config: MEMORY });
    await root.dispose();

    expect(sharedLog(child.container)).to.eq(childLog);
  });
});
