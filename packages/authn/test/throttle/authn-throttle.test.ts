import assert from 'node:assert/strict';
import 'mocha';
import type { IContainer } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { runThrottleConformance, throttleParams } from '@spinajs/authn-testing';
import { ThrottleStore } from '@spinajs/throttle';
import type { KeyedBackoffVerdict, ThrottleFlowRules, ThrottleGate, ThrottleLower, ThrottlePeekVerdict, ThrottleWindow } from '@spinajs/throttle';

import { AuthnThrottle } from '../../src/index.js';
import type { AuthnContext, BackoffParams, ThrottleFlow, ThrottleKey, ThrottleParams } from '../../src/index.js';
import { bind, configuredChild, throttleIn } from '../behaviour/harness.js';

type Call = { op: string; flow: string; gates?: readonly ThrottleGate[]; counted?: readonly string[]; lower?: readonly ThrottleLower[]; clear?: readonly string[]; nowMs: number };

class RecordingStore extends ThrottleStore {
  readonly calls: Call[] = [];
  async attempt(flow: string, gates: readonly ThrottleGate[], counted: readonly string[], nowMs: number): Promise<KeyedBackoffVerdict> {
    this.calls.push({ op: 'attempt', flow, gates, counted, nowMs });
    return { allowed: false, retryAfterSeconds: 3 };
  }
  async peek(flow: string, gates: readonly ThrottleGate[], nowMs: number): Promise<ThrottlePeekVerdict> {
    this.calls.push({ op: 'peek', flow, gates, nowMs });
    return { allowed: true, clean: true };
  }
  async succeed(flow: string, lower: readonly ThrottleLower[], clear: readonly string[], nowMs: number): Promise<void> {
    this.calls.push({ op: 'succeed', flow, lower, clear, nowMs });
  }
  async increment(): Promise<ThrottleWindow> {
    throw new Error('a login throttle opens no window');
  }
}

class WithRules extends AuthnThrottle {
  table(params: ThrottleParams): Record<string, ThrottleFlowRules> {
    return this.rules(params);
  }
}

const backoff = (free: number): BackoffParams => ({ free, baseDelayMs: 1000, maxDelayMs: 60_000 });
const ACCOUNT = backoff(5);
const IP = backoff(20);
const GLOBAL = backoff(100);
const PARAMS: ThrottleParams = { login: { account: ACCOUNT, ip: IP }, mfa: { account: ACCOUNT, ip: IP }, reset: { account: ACCOUNT, ip: IP }, reauth: { account: ACCOUNT }, register: { account: ACCOUNT, ip: IP }, global: null };

const keys: ThrottleKey[] = [
  { kind: 'account', value: 'alice' },
  { kind: 'ip', value: '192.0.2.1' },
  { kind: 'account-ip', value: 'alice|192.0.2.1' },
  { kind: 'global', value: 'login' },
];
const ctx = (now: Date): AuthnContext => ({ now, purpose: 'login' });

describe('AuthnThrottle', () => {
  const kids: IContainer[] = [];
  let store: RecordingStore;

  async function recorded(type: typeof AuthnThrottle = AuthnThrottle, throttle: Record<string, unknown> = {}): Promise<AuthnThrottle> {
    const child = await configuredChild({ authn: { throttle }, throttle: { service: 'RecordingStore' } });
    kids.push(child);
    bind(child, ThrottleStore, 'RecordingStore', (store = new RecordingStore()));
    return child.resolve(type);
  }

  afterEach(async () => {
    for (const c of kids.splice(0)) await c.dispose();
  });

  describe('rules (the flow-rule table)', () => {
    const withIp: ThrottleFlowRules = {
      gates: { account: ACCOUNT, ip: IP },
      counted: ['account-ip'],
      onSuccess: { lower: [{ kind: 'ip', by: 'account-ip' }], clear: ['account', 'account-ip'] },
    };
    const table = async (params: ThrottleParams) => ((await recorded(WithRules)) as WithRules).table(params);

    it('gates and counts each flow by its limits, under a name no other throttle of the store uses; a reset and a registration clear nothing', async () => {
      const keeps = { gates: { account: ACCOUNT, ip: IP }, counted: ['account-ip'] };
      const reauth = { gates: { account: ACCOUNT }, onSuccess: { clear: ['account', 'account-ip'] } };
      assert.deepStrictEqual(await table(PARAMS), { 'authn.login': withIp, 'authn.mfa': withIp, 'authn.reset': keeps, 'authn.reauth': reauth, 'authn.register': keeps });
    });

    it('every flow gates global when it is set', async () => {
      const t = await table({ ...PARAMS, global: GLOBAL });
      assert.deepStrictEqual(t['authn.login'].gates, { account: ACCOUNT, ip: IP, global: GLOBAL });
      assert.deepStrictEqual(t['authn.reauth'].gates, { account: ACCOUNT, global: GLOBAL });
      assert.deepStrictEqual(t['authn.reset'].gates, { account: ACCOUNT, ip: IP, global: GLOBAL });
    });
  });

  it('asks the store that throttle.service names, with the limits of authn.throttle, at ctx.now', async () => {
    const t = await recorded(AuthnThrottle, { login: { account: ACCOUNT, ip: IP }, mfa: { account: ACCOUNT, ip: IP } });
    const now = new Date('2026-10-01T12:00:00.000Z');
    assert.deepStrictEqual(await t.attempt(keys, 'login', ctx(now)), { allowed: false, retryAfterSeconds: 3 });
    assert.deepStrictEqual(await t.peek(keys, 'mfa', ctx(now)), { allowed: true, clean: true });
    assert.deepStrictEqual(store.calls, [
      { op: 'attempt', flow: 'authn.login', gates: [{ id: 'authn.login|account|alice', backoff: ACCOUNT }, { id: 'authn.login|ip|192.0.2.1', backoff: IP }], counted: ['authn.login|account-ip|alice|192.0.2.1'], nowMs: now.getTime() },
      { op: 'peek', flow: 'authn.mfa', gates: [{ id: 'authn.mfa|account|alice', backoff: ACCOUNT }, { id: 'authn.mfa|ip|192.0.2.1', backoff: IP }], nowMs: now.getTime() },
    ]);
  });

  it('succeeds in one store call at the time of the clock, and not at all for reset', async () => {
    const t = await recorded(AuthnThrottle, { login: { account: ACCOUNT, ip: IP } });
    const before = Date.now();
    await t.succeed(keys, 'login');
    await t.succeed(keys, 'reset');
    const [call, ...rest] = store.calls;
    assert.deepStrictEqual(rest, []);
    assert.deepStrictEqual({ ...call, nowMs: 0 }, {
      op: 'succeed',
      flow: 'authn.login',
      lower: [{ targets: [{ id: 'authn.login|ip|192.0.2.1', backoff: IP }], by: ['authn.login|account-ip|alice|192.0.2.1'] }],
      clear: ['authn.login|account|alice', 'authn.login|account-ip|alice|192.0.2.1'],
      nowMs: 0,
    });
    assert.ok(call.nowMs >= before && call.nowMs <= Date.now());
  });

  it('rejects a ctx without a valid now, an unknown flow and a key value that is not a string before the store is called', async () => {
    const t = await recorded();
    const bad = [{ kind: 'account', value: 42 as unknown as string }];
    for (const now of [new Date(NaN), undefined as unknown as Date]) {
      await assert.rejects(t.attempt(keys, 'login', ctx(now)), InvalidArgument);
      await assert.rejects(t.peek(keys, 'login', ctx(now)), InvalidArgument);
    }
    for (const run of [() => t.attempt(keys, 'signup' as ThrottleFlow, ctx(new Date())), () => t.peek(keys, 'signup' as ThrottleFlow, ctx(new Date())), () => t.succeed(keys, 'signup' as ThrottleFlow), () => t.attempt(bad, 'login', ctx(new Date())), () => t.succeed(bad, 'login')]) {
      await assert.rejects(run(), (e: Error) => e instanceof InvalidArgument && e.message.startsWith('AuthnThrottle: '));
    }
    assert.deepStrictEqual(store.calls, []);
  });

  it('gives each container a throttle of its own', async () => {
    const [a, b] = [await recorded(), await recorded()];
    assert.notStrictEqual(a, b);
    assert.strictEqual(await kids[0].resolve(AuthnThrottle), a);
  });
});

describe('AuthnThrottle over the memory store', () => {
  runThrottleConformance(async (c) => {
    const params = throttleParams(c.config);
    const { throttle, child } = await throttleIn(params);
    return { throttle: { throttle, params }, dispose: () => child.dispose() };
  });
});
