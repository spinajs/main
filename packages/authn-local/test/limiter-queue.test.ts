import 'mocha';
import { expect } from 'chai';
import { FakeIdentityStore, MemoryPasswordCredentialStore } from '@spinajs/authn-testing';
import type { AuthnContext, Credentials } from '@spinajs/authn/contracts';
import { RateLimiterRejectedException } from '@spinajs/util';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';

import { Argon2PasswordHasher } from '../src/hasher.js';
import { AUTHN_LOCAL_CONFIGURATION_SCHEMA } from '../src/schema.js';
import { LocalPasswordStrategy } from '../src/strategy.js';
import { localApp, startLocal } from './support/local-app.js';
import { configurationViolations, createTestApp, disposeTestApps } from '@spinajs/testing';

const LOGIN = 'alice@example.com';
const PASSWORD = 'Correct-Horse-9';
const CTX: AuthnContext = { now: new Date('2026-10-03T12:00:00Z'), purpose: 'login', ip: '203.0.113.7' };
const pw = (login: string, password: string): Credentials => ({ kind: 'password', login, password });

/** Lowers the cost of the operations that only fill the queue. */
const CHEAP = { argon2: { memoryCost: 1024, timeCost: 2, parallelism: 1 } };

/** The hasher of an app with these `authn.local.hasher` settings. */
const hasherWith = async (settings: Record<string, unknown>) => (await localApp({ hasher: settings })).app.resolve(Argon2PasswordHasher);

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Settles to the error a promise rejects with, or fails when it fulfils. */
async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (err) {
    return err;
  }
  throw new Error('expected a rejection');
}

async function withPoolSize<T>(size: string | undefined, f: () => T | Promise<T>): Promise<T> {
  const before = process.env.UV_THREADPOOL_SIZE;
  if (size === undefined) delete process.env.UV_THREADPOOL_SIZE;
  else process.env.UV_THREADPOOL_SIZE = size;
  try {
    return await f();
  } finally {
    if (before === undefined) delete process.env.UV_THREADPOOL_SIZE;
    else process.env.UV_THREADPOOL_SIZE = before;
  }
}

describe('Argon2PasswordHasher bounded queue', function () {
  this.timeout(60_000);
  afterEach(disposeTestApps);

  it('the 4th concurrent operation of maxConcurrent 1 and maxQueue 2 rejects with RateLimiterRejectedException at once', async () => {
    const hasher = await hasherWith({ maxConcurrent: 1, maxQueue: 2 });

    const running = hasher.hash(PASSWORD);
    const first = hasher.verify(null, PASSWORD);
    const second = hasher.verify(null, PASSWORD);
    await tick();
    expect(hasher.stats.queued).to.equal(2);

    expect(await rejection(hasher.verify(null, PASSWORD))).to.be.instanceOf(RateLimiterRejectedException);
    expect(await rejection(hasher.hash(PASSWORD))).to.be.instanceOf(RateLimiterRejectedException);

    expect(await Promise.all([first, second])).to.deep.equal([false, false]);
    expect(await hasher.verify(await running, PASSWORD)).to.equal(true);
  });

  for (const [label, options, queue] of [
    ['defaults maxQueue to 64', {}, 64],
    ['takes the configured maxQueue', { maxQueue: 5 }, 5],
  ] as const) {
    it(label, async () => {
      const hasher = await hasherWith({ maxConcurrent: 1, ...options });
      const accepted = Array.from({ length: queue + 1 }, () => hasher.hashWith(PASSWORD, CHEAP));
      expect(await rejection(hasher.hashWith(PASSWORD, CHEAP))).to.be.instanceOf(RateLimiterRejectedException);
      await Promise.all(accepted);
    });
  }

  describe('default maxConcurrent follows the libuv thread pool', () => {
    const peakWith = (size: string | undefined, settings: Record<string, unknown> = {}) =>
      withPoolSize(size, async () => {
        const hasher = await hasherWith(settings);
        await Promise.all(Array.from({ length: 10 }, () => hasher.hashWith(PASSWORD, CHEAP)));
        return hasher.stats.peak;
      });

    it('is one thread less than the pool, and at least 1', async () => {
      expect(await peakWith(undefined), 'unset').to.equal(3);
      expect(await peakWith('8')).to.equal(7);
      expect(await peakWith('1')).to.equal(1);
      expect(await peakWith('many'), 'no number').to.equal(3);
    });

    it('is overridden by a configured maxConcurrent', async () => {
      expect(await peakWith('8', { maxConcurrent: 2 })).to.equal(2);
    });
  });
});

describe('LocalPasswordStrategy with a saturated hasher', function () {
  this.timeout(60_000);
  afterEach(disposeTestApps);

  async function setup() {
    const identities = new FakeIdentityStore();
    const passwords = new MemoryPasswordCredentialStore();
    const { app, hasher } = await startLocal({ identities, passwords, local: { hasher: { maxConcurrent: 1, maxQueue: 0 } } });
    const strategy = await app.resolve(LocalPasswordStrategy);
    const alice = identities.add({ login: LOGIN, email: LOGIN });
    await passwords.set(alice, await hasher.hash(PASSWORD));
    return { identities, passwords, hasher, strategy };
  }

  it('answers throttled with retryAfterSeconds 1 for a known and an unknown login', async () => {
    const { hasher, strategy } = await setup();
    const running = hasher.hash(PASSWORD);

    expect(await strategy.verify(pw(LOGIN, PASSWORD), CTX)).to.deep.equal({ ok: false, reason: 'throttled', retryAfterSeconds: 1 });
    expect(await strategy.verify(pw('nobody@example.com', PASSWORD), CTX)).to.deep.equal({ ok: false, reason: 'throttled', retryAfterSeconds: 1 });

    await running;
  });

  it('verifies again once the hasher is free', async () => {
    const { hasher, strategy } = await setup();
    const running = hasher.hash(PASSWORD);
    await strategy.verify(pw(LOGIN, PASSWORD), CTX);
    await running;

    const outcome = await strategy.verify(pw(LOGIN, PASSWORD), CTX);
    expect(outcome.ok).to.equal(true);
  });

  it('a store that refuses work with the same error fails the login and is not taken for a busy hasher', async () => {
    const { identities, passwords, strategy } = await setup();
    const refused = new RateLimiterRejectedException();
    const failing = async () => {
      throw refused;
    };

    passwords.get = failing;
    expect(await rejection(strategy.verify(pw(LOGIN, PASSWORD), CTX))).to.equal(refused);
    identities.findByLogin = failing;
    expect(await rejection(strategy.verify(pw(LOGIN, PASSWORD), CTX))).to.equal(refused);
  });
});

describe('authn.local.hasher schema', function () {
  this.timeout(30_000);
  afterEach(disposeTestApps);

  const SCHEMAS = [AUTHN_CONFIGURATION_SCHEMA, AUTHN_LOCAL_CONFIGURATION_SCHEMA];

  it('still refuses every argon2 cost key (H30)', async () => {
    for (const key of ['memoryCost', 'timeCost', 'parallelism', 'hashLength', 'saltLength', 'type', 'cost']) {
      expect(await configurationViolations({ schemas: SCHEMAS, config: { authn: { local: { hasher: { [key]: 1 } } } } }), key).to.include(`authn.local.hasher.${key}`);
    }
  });

  it('fills maxQueue with 64 and keeps a configured one', async () => {
    expect((await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: { local: {} } } })).config.get('authn.local.hasher.maxQueue')).to.equal(64);
    await disposeTestApps();
    expect((await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: { local: { hasher: { maxQueue: 0 } } } } })).config.get('authn.local.hasher.maxQueue')).to.equal(0);
  });

  it('leaves maxConcurrent unset so the default follows the thread pool', async () => {
    expect((await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: { local: {} } } })).config.get('authn.local.hasher.maxConcurrent')).to.equal(undefined);
  });
});
