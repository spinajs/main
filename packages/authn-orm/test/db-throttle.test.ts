import { DEFAULT_THROTTLE, FakeClock, pwKeys } from '@spinajs/authn-testing';
import type { AuthnContext, ThrottleKey } from '@spinajs/authn/contracts';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { QueryContext } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';

import { createHmac } from 'node:crypto';

import { DbAuthnThrottle, ThrottleParams, readInstant } from '../src/index.js';
import { DbThrottleStore } from '../src/throttle/db-throttle-store.js';
import type { ClaimState, ClaimWrite, Claimed, DbThrottleStoreOptions, StoreTimes } from '../src/throttle/db-throttle-store.js';
import { DB_KINDS, TestDb, bootDb, rawQuery } from './support/db.js';

const IP = '192.0.2.10';
const OTHER_IP = '192.0.2.20';
const T0 = new Date('2026-06-01T10:00:00.000Z');
const HASH_KEY = 'n4-throttle-test-hash-key-0123456789abcdef';

const ctxAt = (now: Date): AuthnContext => ({ now, ip: IP, userAgent: 'authn-orm-test', purpose: 'login' });

interface Row {
  k: string;
  attempts: number;
  last_text: string;
  next_text: string;
}

async function rows(db: TestDb): Promise<Row[]> {
  const out = (await rawQuery(db.driver, 'SELECT k, attempts, CAST(last_attempt_at AS TEXT) AS last_text, CAST(next_allowed_at AS TEXT) AS next_text FROM authn_throttle ORDER BY k')) as Row[];
  return out.map((r) => ({ ...r, attempts: Number(r.attempts) }));
}

async function row(db: TestDb, k: string): Promise<Row | undefined> {
  return (await rows(db)).find((r) => r.k === k);
}

async function plant(db: TestDb, k: string, attempts: number, last: string, next: string): Promise<void> {
  // The driver writes a bound Date through the connection's datetime converter, as the models do.
  await rawQuery(db.driver, 'INSERT INTO authn_throttle (k, attempts, last_attempt_at, next_allowed_at, updated_at) VALUES (?, ?, ?, ?, ?)', [k, attempts, new Date(last), new Date(next), new Date(last)], QueryContext.Insert);
}

async function rejectsWith(p: Promise<unknown>, message: RegExp): Promise<void> {
  let err: unknown;
  try {
    await p;
  } catch (e) {
    err = e;
  }
  expect(err).to.be.instanceOf(InvalidArgument);
  expect((err as Error).message).to.match(message);
}

/** Runs `between` once, right after the first gating key of the next attempt was claimed. */
class InterleavingThrottle extends DbAuthnThrottle {
  public between: (() => Promise<void>) | undefined;

  protected override createStore(options: DbThrottleStoreOptions): DbThrottleStore {
    const owner = this;
    return new (class extends DbThrottleStore {
      protected override async claimKey(k: string, delay: (n: number) => number, state: ClaimState | undefined, t: StoreTimes, rest?: readonly string[]): Promise<Claimed> {
        const r = await super.claimKey(k, delay, state, t, rest);
        const between = owner.between;
        if (between && r.ok) {
          owner.between = undefined;
          await between();
        }
        return r;
      }
    })(options);
  }
}

/** Every write misses, as if other attempts always won the race. */
class AlwaysMissThrottle extends DbAuthnThrottle {
  public writes = 0;

  protected override createStore(options: DbThrottleStoreOptions): DbThrottleStore {
    const owner = this;
    return new (class extends DbThrottleStore {
      protected override async writeLive(): Promise<boolean> {
        owner.writes++;
        return false;
      }

      protected override async insertOrTakeStale(): Promise<boolean> {
        owner.writes++;
        return false;
      }
    })(options);
  }
}

/** Counts the writes that try to count an attempt on a row. */
class WriteCountingThrottle extends DbAuthnThrottle {
  public writes = 0;

  protected override createStore(options: DbThrottleStoreOptions): DbThrottleStore {
    const counted = (): void => {
      this.writes++;
    };
    return new (class extends DbThrottleStore {
      protected override async writeLive(w: ClaimWrite, n: number, t: StoreTimes): Promise<boolean> {
        counted();
        return super.writeLive(w, n, t);
      }
    })(options);
  }
}

describe('DbAuthnThrottle arguments', () => {
  const throttle = new DbAuthnThrottle(DEFAULT_THROTTLE);

  it('throws InvalidArgument when ctx.now is not a valid Date', async () => {
    for (const now of [new Date(NaN), '2026-06-01T10:00:00Z', undefined]) {
      let err: unknown;
      try {
        await throttle.attempt(pwKeys('a@example.test', IP), 'login', { ...ctxAt(T0), now } as unknown as AuthnContext);
      } catch (e) {
        err = e;
      }
      expect(err, String(now)).to.be.instanceOf(InvalidArgument);
    }
  });

  it('throws InvalidArgument when a key value is not a string', async () => {
    const keys = [{ kind: 'account', value: 42 }] as unknown as ThrottleKey[];
    let err: unknown;
    try {
      await throttle.attempt(keys, 'login', ctxAt(T0));
    } catch (e) {
      err = e;
    }
    expect(err).to.be.instanceOf(InvalidArgument);
    err = undefined;
    try {
      await throttle.succeed(keys, 'login');
    } catch (e) {
      err = e;
    }
    expect(err).to.be.instanceOf(InvalidArgument);
  });

  it('attempt and succeed reject any bad key, also one the flow ignores, a null one and one passed to a reset', async () => {
    const valid = pwKeys('a@example.test', IP);
    const badKeys = [[...valid, { kind: 'device', value: 42 }], [...valid, null], [null]] as unknown as ThrottleKey[][];
    for (const keys of badKeys) {
      for (const flow of ['login', 'reset'] as const) {
        await rejectsWith(throttle.attempt(keys, flow, ctxAt(T0)), /^DbAuthnThrottle: the value of a "(device|undefined)" key must be a string$/);
        await rejectsWith(throttle.succeed(keys, flow), /^DbAuthnThrottle: the value of a "(device|undefined)" key must be a string$/);
      }
    }
    // A peek checks only the keys that gate.
    expect(await new DbAuthnThrottle(DEFAULT_THROTTLE).peek([{ kind: 'device', value: 42 }] as unknown as ThrottleKey[], 'login', ctxAt(T0))).to.deep.eq({ allowed: true, clean: true });
  });

  it('rejects ctx.now first, then the flow, before it loads anything', async () => {
    class CountingInit extends DbAuthnThrottle {
      public inits = 0;
      public override async init(): Promise<void> {
        this.inits++;
        throw new InvalidOperation('init');
      }
    }
    const t = new CountingInit();
    const bad = [{ kind: 'account', value: 42 }] as unknown as ThrottleKey[];
    await rejectsWith(t.attempt(bad, 'signup' as never, ctxAt(new Date(NaN))), /^DbAuthnThrottle\.attempt: ctx\.now must be a valid Date$/);
    await rejectsWith(t.attempt(bad, 'login', ctxAt(new Date(Date.UTC(10000, 0, 1)))), /^DbAuthnThrottle\.attempt: ctx\.now must be a valid Date$/);
    await rejectsWith(t.peek(bad, 'signup' as never, ctxAt(new Date(NaN))), /^DbAuthnThrottle\.peek: ctx\.now must be a valid Date$/);
    await rejectsWith(t.attempt(bad, 'signup' as never, ctxAt(T0)), /^DbAuthnThrottle: unknown flow "signup"$/);
    await rejectsWith(t.peek(bad, 'signup' as never, ctxAt(T0)), /^DbAuthnThrottle: unknown flow "signup"$/);
    await rejectsWith(t.succeed(bad, 'signup' as never), /^DbAuthnThrottle: unknown flow "signup"$/);
    expect(t.inits).to.eq(0);
  });

  it('keeps k stable for the same input and apart per flow, kind and hash key', () => {
    const key: ThrottleKey = { kind: 'account', value: 'alice@example.test' };
    const keyed = new DbAuthnThrottle(DEFAULT_THROTTLE, { hashKey: 'a-configured-audit-hash-key-0123456789' });
    expect(throttle.rowKey('login', key)).to.eq(throttle.rowKey('login', { ...key }));
    expect(throttle.rowKey('login', key)).to.match(/^[A-Za-z0-9_-]{43}$/);
    expect(throttle.rowKey('login', key)).to.not.eq(throttle.rowKey('mfa', key));
    expect(throttle.rowKey('login', key)).to.not.eq(throttle.rowKey('login', { kind: 'ip', value: key.value }));
    expect(keyed.rowKey('login', key)).to.not.eq(throttle.rowKey('login', key));
  });
});

for (const kind of DB_KINDS) {
  describe(`DbAuthnThrottle store (${kind})`, function () {
    this.timeout(60000);

    let db: TestDb;
    let clock: FakeClock;

    before(async function () {
      db = await bootDb(this, kind, 'throttle_store', { config: { authn: { throttle: { login: { account: { free: 2, baseDelayMs: 1000, maxDelayMs: 60000 } } }, audit: { hashKey: { secret: HASH_KEY } } } } });
    });

    after(async () => {
      await db?.dispose();
    });

    beforeEach(async () => {
      await rawQuery(db.driver, 'DELETE FROM authn_throttle', [], QueryContext.Delete);
      clock = new FakeClock(T0);
      clock.install();
    });

    afterEach(() => {
      clock.uninstall();
    });

    it('SR-19: stores no raw login or IP, only keyed hashes', async () => {
      const login = 'secret-login@example.test';
      const ip = '203.0.113.7';
      const throttle = new DbAuthnThrottle(DEFAULT_THROTTLE);
      expect(await throttle.attempt(pwKeys(login, ip), 'login', ctxAt(T0))).to.deep.eq({ allowed: true });

      const all = await rows(db);
      expect(all.map((r) => r.k).sort()).to.deep.eq(
        pwKeys(login, ip)
          .map((key) => throttle.rowKey('login', key))
          .sort(),
      );
      for (const r of all) {
        expect(r.k).to.match(/^[A-Za-z0-9_-]{43}$/);
        for (const part of [login, ip, 'secret-login', '203.0.113']) {
          expect(r.k).to.not.contain(part);
        }
      }
    });

    it('reads authn.throttle from its container when given no params', async () => {
      const throttle = await db.container.resolve(DbAuthnThrottle);
      const keys: ThrottleKey[] = [{ kind: 'account', value: 'from-config@example.test' }];
      await throttle.init();
      expect(throttle.params.login.account?.free).to.eq(2);
      expect(await throttle.attempt(keys, 'login', ctxAt(T0))).to.deep.eq({ allowed: true });
      expect(await throttle.attempt(keys, 'login', ctxAt(T0))).to.deep.eq({ allowed: true });
      expect(await throttle.attempt(keys, 'login', ctxAt(T0))).to.deep.eq({ allowed: false, retryAfterSeconds: 1 });
    });

    it('keys rows with authn.audit.hashKey.secret from the configuration', async () => {
      const key: ThrottleKey = { kind: 'account', value: 'keyed@example.test' };
      const fromConfig = await db.container.resolve(DbAuthnThrottle);
      await fromConfig.init();
      const expected = createHmac('sha256', HASH_KEY).update('login|account|keyed@example.test', 'utf8').digest('base64url');
      expect(fromConfig.rowKey('login', key)).to.eq(expected);
      expect(fromConfig.rowKey('login', key)).to.eq(new DbAuthnThrottle(DEFAULT_THROTTLE, { hashKey: HASH_KEY }).rowKey('login', key));
      expect(fromConfig.rowKey('login', key)).to.not.eq(new DbAuthnThrottle(DEFAULT_THROTTLE).rowKey('login', key));

      expect(await fromConfig.attempt([key], 'login', ctxAt(T0))).to.deep.eq({ allowed: true });
      expect((await rows(db)).map((r) => r.k)).to.deep.eq([expected]);
    });

    it('peek refuses while a delay holds and writes nothing (K5)', async () => {
      const params: ThrottleParams = { ...DEFAULT_THROTTLE, login: { account: { free: 1, baseDelayMs: 2000, maxDelayMs: 2000 } } };
      const throttle = new DbAuthnThrottle(params);
      const keys = pwKeys('peek@example.test', IP);
      expect(await throttle.peek(keys, 'login', ctxAt(T0))).to.deep.eq({ allowed: true, clean: true });
      expect(await rows(db)).to.deep.eq([]);
      expect(await throttle.attempt(keys, 'login', ctxAt(T0))).to.deep.eq({ allowed: true });
      const before = await rows(db);
      expect(await throttle.peek(keys, 'login', ctxAt(T0))).to.deep.eq({ allowed: false, retryAfterSeconds: 2 });
      expect(await throttle.peek(keys, 'mfa', ctxAt(T0))).to.deep.eq({ allowed: true, clean: true });
      expect(await rows(db)).to.deep.eq(before);
      const later = new Date(T0.getTime() + 2000);
      expect(await throttle.peek(keys, 'login', ctxAt(later))).to.deep.eq({ allowed: true, clean: false });
      expect(await throttle.attempt(keys, 'login', ctxAt(later))).to.deep.eq({ allowed: true });
    });

    it('lets one of 20 parallel attempts take over a stale row', async () => {
      const params: ThrottleParams = { ...DEFAULT_THROTTLE, login: { account: { free: 1, baseDelayMs: 1000, maxDelayMs: 1000 } } };
      const throttle = new DbAuthnThrottle(params);
      const key: ThrottleKey = { kind: 'account', value: 'stale-race@example.test' };
      const k = throttle.rowKey('login', key);
      await plant(db, k, 7, '2026-05-30T09:00:00.000Z', '2026-05-30T09:00:30.000Z');

      const results = await Promise.all(Array.from({ length: 20 }, () => throttle.attempt([key], 'login', ctxAt(T0))));

      expect(results.filter((r) => r.allowed)).to.have.length(1);
      for (const r of results.filter((x) => !x.allowed)) {
        expect(r).to.deep.eq({ allowed: false, retryAfterSeconds: 1 });
      }
      expect((await row(db, k))?.attempts).to.eq(1);
    });

    it('undoes the first claim when the second gating key refuses', async () => {
      const throttle = new InterleavingThrottle(DEFAULT_THROTTLE);
      const keys: ThrottleKey[] = [
        { kind: 'account', value: 'undo@example.test' },
        { kind: 'ip', value: IP },
      ];
      for (let i = 0; i < 2; i++) {
        expect(await throttle.attempt(keys, 'login', ctxAt(T0))).to.deep.eq({ allowed: true });
      }
      const [first, second] = keys.map((key) => throttle.rowKey('login', key)).sort();
      const before = await row(db, first);
      expect(before?.attempts).to.eq(2);

      // 90 s after the attempt below: the second key now delays it.
      throttle.between = () => rawQuery(db.driver, 'UPDATE authn_throttle SET next_allowed_at = ? WHERE k = ?', [new Date('2026-06-01T10:01:31.000Z'), second], QueryContext.Update);
      const later = new Date(T0.getTime() + 1000);
      expect(await throttle.attempt(keys, 'login', ctxAt(later))).to.deep.eq({ allowed: false, retryAfterSeconds: 90 });
      expect(throttle.between).to.eq(undefined);

      const after = await row(db, first);
      expect(after).to.deep.eq(before);
    });

    it('deletes a row it inserted when a later key refuses', async () => {
      const throttle = new InterleavingThrottle(DEFAULT_THROTTLE);
      const keys: ThrottleKey[] = [
        { kind: 'account', value: 'undo-insert@example.test' },
        { kind: 'ip', value: OTHER_IP },
      ];
      const [first, second] = keys.map((key) => throttle.rowKey('login', key)).sort();
      throttle.between = () => plant(db, second, 30, '2026-06-01T10:00:00.000Z', '2026-06-01T10:00:05.000Z');
      expect(await throttle.attempt(keys, 'login', ctxAt(T0))).to.deep.eq({ allowed: false, retryAfterSeconds: 5 });
      expect(await row(db, first)).to.eq(undefined);
      expect((await row(db, second))?.attempts).to.eq(30);
    });

    it('fails closed when every write misses, after a bounded number of tries', async () => {
      const throttle = new AlwaysMissThrottle(DEFAULT_THROTTLE);
      expect(await throttle.attempt(pwKeys('miss@example.test', IP), 'login', ctxAt(T0))).to.deep.eq({ allowed: false, retryAfterSeconds: 1 });
      expect(throttle.writes).to.be.greaterThan(1).and.lessThan(1000);
      expect(await rows(db)).to.deep.eq([]);
    });

    it('subtracts the account-ip count from the ip key once when succeed runs twice in parallel', async () => {
      const throttle = new DbAuthnThrottle(DEFAULT_THROTTLE);
      const alice = pwKeys('alice@example.test', IP);
      const bob = pwKeys('bob@example.test', IP);
      for (let i = 0; i < 3; i++) await throttle.attempt(bob, 'login', ctxAt(T0));
      for (let i = 0; i < 2; i++) await throttle.attempt(alice, 'login', ctxAt(T0));
      const ipK = throttle.rowKey('login', { kind: 'ip', value: IP });
      expect((await row(db, ipK))?.attempts).to.eq(5);

      await Promise.all([throttle.succeed(alice, 'login'), throttle.succeed(alice, 'login')]);

      expect((await row(db, ipK))?.attempts).to.eq(3);
      expect(await row(db, throttle.rowKey('login', alice[0]))).to.eq(undefined);
      expect(await row(db, throttle.rowKey('login', alice[1]))).to.eq(undefined);
      expect((await row(db, throttle.rowKey('login', bob[0])))?.attempts).to.eq(3);
    });

    it('succeed keeps the ip schedule running from its last attempt', async () => {
      const params: ThrottleParams = { ...DEFAULT_THROTTLE, login: { account: DEFAULT_THROTTLE.login.account, ip: { free: 1, baseDelayMs: 4000, maxDelayMs: 60000 } } };
      const throttle = new DbAuthnThrottle(params);
      const ipK = throttle.rowKey('login', { kind: 'ip', value: IP });
      await throttle.attempt(pwKeys('carol@example.test', IP), 'login', ctxAt(T0));
      clock.set(new Date(T0.getTime() + 8000));
      await throttle.attempt(pwKeys('dave@example.test', IP), 'login', ctxAt(clock.now()));
      expect((await row(db, ipK))?.attempts).to.eq(2);

      await throttle.succeed(pwKeys('dave@example.test', IP), 'login');

      const r = await row(db, ipK);
      expect(r?.attempts).to.eq(1);
      // attempt 1 after free 1 waits 4 s from the last attempt (T0 + 8 s)
      expect(readInstant(r!.next_text)?.getTime()).to.eq(T0.getTime() + 12000);
    });

    describe('callers whose clocks differ', () => {
      const account: ThrottleKey = { kind: 'account', value: 'skew@example.test' };
      const at = (ms: number): AuthnContext => ctxAt(new Date(T0.getTime() + ms));
      const withAccount = (free: number, baseDelayMs = 1000): DbAuthnThrottle => new DbAuthnThrottle({ ...DEFAULT_THROTTLE, login: { account: { free, baseDelayMs, maxDelayMs: 60000 } } });
      const lastOf = async (k: string): Promise<number | undefined> => readInstant((await row(db, k))!.last_text)?.getTime();

      for (const behindMs of [2, 5000]) {
        it(`lets a free attempt pass whose now is ${behindMs} ms before the last one`, async () => {
          const throttle = withAccount(5);
          const k = throttle.rowKey('login', account);
          expect(await throttle.attempt([account], 'login', at(0))).to.deep.eq({ allowed: true });

          expect(await throttle.peek([account], 'login', at(-behindMs))).to.deep.eq({ allowed: true, clean: false });
          expect(await throttle.attempt([account], 'login', at(-behindMs))).to.deep.eq({ allowed: true });

          expect((await row(db, k))?.attempts).to.eq(2);
          expect(await lastOf(k), 'last_attempt_at does not go back').to.eq(T0.getTime());
        });
      }

      it('passes and counts 20 parallel free attempts with mixed clocks', async () => {
        const throttle = withAccount(21);
        const offsets = Array.from({ length: 20 }, (_, i) => [0, -2, 7, -5000, 1500][i % 5]);

        const results = await Promise.all(offsets.map((ms) => throttle.attempt([account], 'login', at(ms))));

        expect(results).to.deep.eq(offsets.map(() => ({ allowed: true })));
        const k = throttle.rowKey('login', account);
        expect((await row(db, k))?.attempts).to.eq(20);
        expect(await lastOf(k)).to.eq(T0.getTime() + 1500);
      });

      it('lets exactly the budget pass of 20 parallel attempts with mixed clocks', async () => {
        const throttle = withAccount(5, 10_000);
        const offsets = Array.from({ length: 20 }, (_, i) => [0, -2, 7, -5000, 1500][i % 5]);

        const results = await Promise.all(offsets.map((ms) => throttle.attempt([account], 'login', at(ms))));

        expect(results.filter((r) => r.allowed)).to.have.length(5);
        expect((await row(db, throttle.rowKey('login', account)))?.attempts).to.eq(5);
      });

      it('delays everybody once the budget is spent, longer for a caller behind', async () => {
        const throttle = withAccount(2, 2000);
        await throttle.attempt([account], 'login', at(0));
        expect(await throttle.attempt([account], 'login', at(0))).to.deep.eq({ allowed: true });

        expect(await throttle.attempt([account], 'login', at(0))).to.deep.eq({ allowed: false, retryAfterSeconds: 2 });
        expect(await throttle.attempt([account], 'login', at(-5000))).to.deep.eq({ allowed: false, retryAfterSeconds: 7 });
        expect(await throttle.attempt([account], 'login', at(1999))).to.deep.eq({ allowed: false, retryAfterSeconds: 1 });
        expect((await row(db, throttle.rowKey('login', account)))?.attempts).to.eq(2);
        expect(await throttle.attempt([account], 'login', at(2000))).to.deep.eq({ allowed: true });
      });

      it('runs the delay from the last attempt when a caller behind spends the budget', async () => {
        const throttle = withAccount(2, 2000);
        await throttle.attempt([account], 'login', at(0));
        expect(await throttle.attempt([account], 'login', at(-5000))).to.deep.eq({ allowed: true });

        expect(await throttle.attempt([account], 'login', at(0))).to.deep.eq({ allowed: false, retryAfterSeconds: 2 });
        expect(await throttle.attempt([account], 'login', at(1999))).to.deep.eq({ allowed: false, retryAfterSeconds: 1 });
        expect(await throttle.attempt([account], 'login', at(2000))).to.deep.eq({ allowed: true });
      });

      it('counts an account-ip row at once for a caller behind', async () => {
        const throttle = new WriteCountingThrottle(DEFAULT_THROTTLE);
        const book: ThrottleKey = { kind: 'account-ip', value: `skew@example.test|${IP}` };
        await throttle.attempt([book], 'login', at(0));
        throttle.writes = 0;

        await throttle.attempt([book], 'login', at(-5000));

        expect(throttle.writes).to.eq(1);
        const k = throttle.rowKey('login', book);
        expect((await row(db, k))?.attempts).to.eq(2);
        expect(await lastOf(k)).to.eq(T0.getTime());
      });

      it('a success that lowers a key into its budget delays nobody, also a caller behind', async () => {
        const params: ThrottleParams = { ...DEFAULT_THROTTLE, login: { account: DEFAULT_THROTTLE.login.account, ip: { free: 2, baseDelayMs: 4000, maxDelayMs: 60000 } } };
        const throttle = new DbAuthnThrottle(params);
        await throttle.attempt(pwKeys('carol@example.test', IP), 'login', at(0));
        await throttle.attempt(pwKeys('dave@example.test', IP), 'login', at(0));

        await throttle.succeed(pwKeys('dave@example.test', IP), 'login');

        expect((await row(db, throttle.rowKey('login', { kind: 'ip', value: IP })))?.attempts).to.eq(1);
        expect(await throttle.attempt(pwKeys('erin@example.test', IP), 'login', at(-5000))).to.deep.eq({ allowed: true });
      });

      it('undoes the claim of a caller behind', async () => {
        const throttle = new InterleavingThrottle(DEFAULT_THROTTLE);
        const keys: ThrottleKey[] = [account, { kind: 'ip', value: IP }];
        await throttle.attempt(keys, 'login', at(0));
        const [first, second] = keys.map((key) => throttle.rowKey('login', key)).sort();
        const before = await row(db, first);

        throttle.between = () => rawQuery(db.driver, 'UPDATE authn_throttle SET next_allowed_at = ? WHERE k = ?', [new Date(T0.getTime() + 5000), second], QueryContext.Update);
        expect(await throttle.attempt(keys, 'login', at(-5000))).to.deep.eq({ allowed: false, retryAfterSeconds: 10 });

        expect(await row(db, first)).to.deep.eq(before);
      });

      it('an attempt of a caller behind does not let the row go stale or be purged early', async () => {
        const params: ThrottleParams = { ...DEFAULT_THROTTLE, resetAfterSeconds: 60, login: { account: { free: 5, baseDelayMs: 1000, maxDelayMs: 60000 } } };
        const throttle = new DbAuthnThrottle(params);
        const k = throttle.rowKey('login', account);
        await throttle.attempt([account], 'login', at(0));
        await throttle.attempt([account], 'login', at(-5000));

        expect(await throttle.purge(new Date(T0.getTime() + 59_999))).to.eq(0);
        await throttle.attempt([account], 'login', at(59_999));
        expect((await row(db, k))?.attempts).to.eq(3);

        expect(await throttle.purge(new Date(T0.getTime() + 119_999))).to.eq(1);
      });
    });

    it('purge throws InvalidArgument on an invalid date', async () => {
      const throttle = new DbAuthnThrottle(DEFAULT_THROTTLE);
      let err: unknown;
      try {
        await throttle.purge(new Date(NaN));
      } catch (e) {
        err = e;
      }
      expect(err).to.be.instanceOf(InvalidArgument);
    });

    it('purges stale rows only', async () => {
      const throttle = new DbAuthnThrottle(DEFAULT_THROTTLE);
      const now = new Date('2026-06-03T10:00:00.000Z');
      await plant(db, 'stale', 3, '2026-06-01T09:00:00.000Z', '2026-06-01T09:00:01.000Z');
      await plant(db, 'live', 3, '2026-06-02T11:00:00.000Z', '2026-06-02T11:00:01.000Z');
      await plant(db, 'idle-but-delaying', 30, '2026-06-01T09:00:00.000Z', '2026-06-04T09:00:00.000Z');
      await plant(db, 'blocked', 9, '2026-06-03T09:59:59.000Z', '2026-06-03T10:05:00.000Z');

      expect(await throttle.purge(now)).to.eq(1);

      expect((await rows(db)).map((r) => r.k).sort()).to.deep.eq(['blocked', 'idle-but-delaying', 'live']);
    });
  });
}
