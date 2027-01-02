import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { bindConfigurationContainer } from '@spinajs/configuration';
import { disposeTestApps, fakeContainer } from '@spinajs/testing';
import type { BackoffParams } from '@spinajs/util';
import { KeyedBackoff, MemoryThrottleStore, Throttle } from '../src/index.js';
import type { KeyedBackoffVerdict, ThrottleGate, ThrottleKey } from '../src/index.js';

const ACCOUNT: BackoffParams = { free: 5, baseDelayMs: 1000, maxDelayMs: 60_000 };
const IP: BackoffParams = { free: 6, baseDelayMs: 1000, maxDelayMs: 300_000 };
const LONG: BackoffParams = { free: 1, baseDelayMs: 600_000, maxDelayMs: 600_000 };

const gate = (id: string, backoff: BackoffParams = ACCOUNT): ThrottleGate => ({ id, backoff });

class Sweeps extends KeyedBackoff {
  readonly batches: (number | undefined)[] = [];
  override sweep(nowMs: number, batch?: number): void {
    this.batches.push(batch);
    super.sweep(nowMs, batch);
  }
}

class SweptStore extends MemoryThrottleStore {
  protected override createTable(): KeyedBackoff {
    return new Sweeps({ maxRows: 1000, resetAfterMs: 1000 });
  }
}

function make(maxRows = 1000, type: typeof MemoryThrottleStore = MemoryThrottleStore) {
  const store = bindConfigurationContainer(new type(), fakeContainer({ 'throttle.maxRows': maxRows, 'throttle.resetAfterSeconds': 86_400 }));
  const log = { warn: sinon.stub(), warnOnce: sinon.stub() };
  Object.defineProperty(store, 'Log', { value: log });
  return { store, log, row: (flow: string, id: string) => store.table(flow).row(store.rowKey(id)) };
}

function expectAllowed(v: KeyedBackoffVerdict, why = ''): void {
  expect(v.allowed, `allowed ${why}`).to.equal(true);
}

function expectRefused(v: KeyedBackoffVerdict, seconds: number, why = ''): void {
  expect(v, `refused ${why}`).to.deep.equal({ allowed: false, retryAfterSeconds: seconds });
}

describe('MemoryThrottleStore', () => {
  after(disposeTestApps);

  it('keeps no id as given, in rows or windows, and two stores key one id apart', async () => {
    const { store } = make();
    await store.attempt('login', [gate('login|account|ann@example.test')], ['login|account-ip|ann'], 0);
    await store.increment('ip:203.0.113.7', 60);
    const windows = (store as unknown as { windows: Map<string, unknown> }).windows;
    for (const key of [...[...store.table('login').entries()].map(([k]) => k), ...windows.keys()]) expect(key).to.match(/^[\w-]{43}$/);
    expect(make().store.rowKey('a')).to.not.equal(store.rowKey('a'));
  });

  it("sweeps the attempt's flow with a full batch and every other flow in use with a quarter", async () => {
    const { store } = make(1000, SweptStore);
    await store.attempt('mfa', [gate('a')], [], 0);
    await store.attempt('login', [gate('a')], [], 0);
    // undefined: the table's own sweepBatch, inside KeyedBackoff.attempt.
    expect((store.table('login') as Sweeps).batches).to.deep.equal([undefined]);
    expect((store.table('mfa') as Sweeps).batches).to.deep.equal([undefined, 2]);
  });

  it('peeks clean only while no live row holds a gate', async () => {
    const { store } = make();
    expect(await store.peek('login', [gate('a')], 0)).to.deep.equal({ allowed: true, clean: true });
    await store.attempt('login', [gate('a')], [], 0);
    expect(await store.peek('login', [gate('a'), gate('b')], 0)).to.deep.equal({ allowed: true, clean: false });
    expect(await store.peek('mfa', [gate('a')], 0)).to.deep.equal({ allowed: true, clean: true });
    expect(await store.peek('login', [gate('a')], 86_400_000)).to.deep.equal({ allowed: true, clean: true });
    await store.attempt('login', [gate('held', LONG)], [], 0);
    expectRefused(await store.peek('login', [gate('held', LONG)], 1000), 599);
  });

  describe('a full table', () => {
    it('refuses the new row, warns once without a key, and leaves the other flows alone', async () => {
      const { store, log } = make(4);
      for (const id of ['a', 'b', 'c', 'd']) expectAllowed(await store.attempt('login', [gate(id, LONG)], [], 0));
      expectRefused(await store.attempt('login', [gate('e', LONG)], [], 1000), 599);
      expectRefused(await store.attempt('login', [gate('f', LONG)], [], 1000), 599);
      expectAllowed(await store.attempt('mfa', [gate('e', LONG)], [], 1000));
      expect(log.warn.args).to.have.length(1);
      expect(log.warn.args[0][0]).to.deep.equal({ maxRows: 4, flow: 'login' });
    });

    it('ends the hold-off of a nearly full table on a success, even with no ids', async () => {
      const { store } = make(200);
      for (let i = 0; i < 199; i++) expectAllowed(await store.attempt('login', [gate(`held${i}`, LONG)], [], 0));
      expectAllowed(await store.attempt('login', [gate('idle')], [], 0));
      expectAllowed(await store.attempt('login', [gate('x')], [], 0), 'evicts idle, less than the slack');
      expectRefused(await store.attempt('login', [gate('y')], [], 0), 1, 'held off without a rescan');
      await store.succeed('login', [], [], 0);
      expectAllowed(await store.attempt('login', [gate('y')], [], 0), 'rescans and evicts x');
    });
  });

  describe('succeed: lower', () => {
    it('consumes the by rows and takes the largest count off the target, not the sum', async () => {
      const { store, row } = make();
      for (let i = 0; i < 3; i++) await store.attempt('login', [gate('ip', IP)], ['bob'], 0);
      for (let i = 0; i < 2; i++) await store.attempt('login', [gate('ip', IP)], ['alice', 'alice2'], 0);
      await store.succeed('login', [{ targets: [gate('ip', IP)], by: ['alice', 'alice2', 'missing'] }], [], 0);
      expect(row('login', 'ip')!.attempts).to.equal(3);
      expect(row('login', 'alice')).to.equal(undefined);
      expect(row('login', 'alice2')).to.equal(undefined);
      expect(row('login', 'bob')!.attempts).to.equal(3);
    });

    it('takes nothing off a target for a by row whose run began before it', async () => {
      const { store, row } = make();
      for (let i = 0; i < 2; i++) await store.attempt('login', [], ['alice'], 0);
      for (let i = 0; i < 2; i++) await store.attempt('login', [gate('ip', IP)], [], 1000);
      await store.succeed('login', [{ targets: [gate('ip', IP)], by: ['alice'] }], [], 1000);
      expect(row('login', 'ip')!.attempts).to.equal(2);
      expect(row('login', 'alice')).to.equal(undefined);
    });
  });

  describe('through Throttle', () => {
    const login = () =>
      new Throttle({
        store: make().store,
        flows: {
          login: { gates: { account: ACCOUNT, ip: IP }, counted: ['account-ip'], onSuccess: { lower: [{ kind: 'ip', by: 'account-ip' }], clear: ['account', 'account-ip'] } },
          reset: { gates: { account: { free: 1, baseDelayMs: 60_000, maxDelayMs: 60_000 } } },
        },
      });
    const keys = (account: string, ip = '203.0.113.1'): ThrottleKey[] => [
      { kind: 'account', value: account },
      { kind: 'ip', value: ip },
      { kind: 'account-ip', value: `${ip}/${account}` },
    ];

    it("a success resets the account and leaves other accounts' failures on the ip key", async () => {
      const t = login();
      for (let i = 0; i < 3; i++) expectAllowed(await t.attempt(keys('bob'), 'login', 0), `bob ${i + 1}`);
      for (let i = 0; i < 2; i++) expectAllowed(await t.attempt(keys('alice'), 'login', 0), `alice ${i + 1}`);
      await t.succeed(keys('alice'), 'login', 0);
      for (let i = 0; i < 3; i++) expectAllowed(await t.attempt(keys('carol'), 'login', 0), `carol ${i + 1}`);
      expectRefused(await t.attempt(keys('dave'), 'login', 0), 1, 'the ip key still holds bob and carol');
      for (let i = 0; i < 5; i++) expectAllowed(await t.attempt(keys('alice', '198.51.100.7'), 'login', 1000), `alice reset ${i + 1}`);
    });

    it('a success of a flow without onSuccess clears nothing', async () => {
      const t = login();
      const k = keys('reset@example.test');
      expectAllowed(await t.attempt(k, 'reset', 0));
      expectRefused(await t.attempt(k, 'reset', 0), 60);
      await t.succeed(k, 'reset', 0);
      expectRefused(await t.attempt(k, 'reset', 0), 60, 'after succeed');
    });
  });

  describe('increment', () => {
    let clock: sinon.SinonFakeTimers;
    beforeEach(() => (clock = sinon.useFakeTimers(1_000_000)));
    afterEach(() => clock.restore());

    it('counts in a fixed window per key and starts again when it ends', async () => {
      const { store } = make();
      expect(await store.increment('a', 60)).to.deep.equal({ count: 1, resetAt: 1_060_000 });
      clock.tick(59_999);
      expect(await store.increment('a', 60)).to.deep.equal({ count: 2, resetAt: 1_060_000 });
      expect(await store.increment('b', 60)).to.include({ count: 1 });
      clock.tick(1);
      expect(await store.increment('a', 60)).to.deep.equal({ count: 1, resetAt: 1_120_000 });
    });

    it('gives each of several parallel calls its own count', async () => {
      const { store } = make();
      const counts = await Promise.all(Array.from({ length: 5 }, () => store.increment('a', 60)));
      expect(counts.map((w) => w.count)).to.deep.equal([1, 2, 3, 4, 5]);
    });

    it('forgets the oldest window, not the newest client, when maxRows windows are open', async () => {
      const { store, log } = make(4);
      for (const key of ['a', 'b', 'c', 'd']) await store.increment(key, 60);
      await store.increment('a', 60);
      expect(log.warnOnce.called).to.equal(false);
      expect(await store.increment('e', 60)).to.include({ count: 1 });
      expect(log.warnOnce.args[0][0]).to.equal('windows-full');
      expect(await store.increment('b', 60)).to.include({ count: 2 });
      expect(await store.increment('a', 60)).to.include({ count: 1 });
    });

    it('sweeps ended windows every SWEEP_INTERVAL increments', async () => {
      const { store } = make(100_000);
      const size = () => (store as unknown as { windows: Map<string, unknown> }).windows.size;
      for (let i = 0; i < 100; i++) await store.increment(`old${i}`, 1);
      clock.tick(1000);
      for (let i = 0; i < MemoryThrottleStore.SWEEP_INTERVAL - 101; i++) await store.increment('live', 60);
      expect(size()).to.equal(101);
      await store.increment('live', 60);
      expect(size()).to.equal(1);
    });
  });
});
