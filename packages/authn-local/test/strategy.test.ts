import 'mocha';
import { expect } from 'chai';
import { InvalidOption } from '@spinajs/exceptions';
import { AuthenticationStrategy, IdentityStore, PasswordCredentialStore } from '@spinajs/authn/contracts';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';
import type { AuthnContext, AuthnFacts, Credentials, IdentityRef, StrategyOutcome } from '@spinajs/authn/contracts';
import { DEFAULT_THROTTLE, FakeBackoffThrottle, FakeIdentityStore, MemoryPasswordCredentialStore, MemorySecretStore, MemorySessionIssuer } from '@spinajs/authn-testing';
import { createTestApp, disposeTestApps } from '@spinajs/testing';

import { Argon2PasswordHasher, EXPIRED_PASSWORD_MARKER, PasswordHasher } from '../src/hasher.js';
import { AUTHN_LOCAL_CONFIGURATION_SCHEMA } from '../src/schema.js';
import { LocalPasswordStrategy } from '../src/strategy.js';
import { startLocal } from './support/local-app.js';

const ARGON2_DEFAULT_PREFIX = '$argon2id$v=19$m=65536,t=3,p=4$';
const LOGIN = 'alice@example.com';
const PASSWORD = 'Correct-Horse-9';
const PEPPER = { secret: 'strategy-pepper-0123456789', version: 3 };
const CTX: AuthnContext = { now: new Date('2026-10-03T12:00:00Z'), purpose: 'login', ip: '203.0.113.7' };
const INVALID: StrategyOutcome = { ok: false, reason: 'invalid_credentials' };

const pw = (login: unknown, password: unknown): Credentials => ({ kind: 'password', login, password }) as Credentials;

class StoreDownError extends Error {
  public name = 'StoreDownError';
}

class FailingPasswordStore extends MemoryPasswordCredentialStore {
  public failSet = false;
  public readonly gets: IdentityRef[] = [];
  public readonly sets: { hash: string; expected: string | null | undefined }[] = [];
  public async get(id: IdentityRef): Promise<string | null> {
    this.gets.push(id);
    return super.get(id);
  }
  public async set(id: IdentityRef, hash: string, expected?: string | null): Promise<boolean> {
    this.sets.push({ hash, expected });
    if (this.failSet) {
      // Some ORM paths put the query bindings, i.e. the new hash, into the message.
      throw new StoreDownError(`insert failed with bindings [${hash}]`);
    }
    return super.set(id, hash, expected);
  }
}

async function setup(local: Record<string, unknown> = {}) {
  const identities = new FakeIdentityStore();
  const passwords = new FailingPasswordStore();
  const { app, hasher, warnings } = await startLocal({ identities, passwords, local });
  const strategy = await app.resolve(LocalPasswordStrategy);
  const alice = identities.add({ login: LOGIN, email: LOGIN });
  await passwords.set(alice, await hasher.hash(PASSWORD));
  passwords.writes.length = 0;
  passwords.gets.length = 0;
  passwords.sets.length = 0;
  return { identities, passwords, hasher, warnings, strategy, alice };
}

async function runs(hasher: Argon2PasswordHasher, f: () => Promise<unknown>): Promise<number> {
  const before = hasher.stats.runs;
  await f();
  return hasher.stats.runs - before;
}

async function elapsedMs(f: () => Promise<unknown>): Promise<number> {
  const start = process.hrtime.bigint();
  await f();
  return Number(process.hrtime.bigint() - start) / 1e6;
}

const median3 = (xs: number[]) => [...xs].sort((a, b) => a - b)[1];

describe('LocalPasswordStrategy', function () {
  this.timeout(60_000);
  afterEach(disposeTestApps);

  it('is the interactive local password strategy', async () => {
    const { strategy } = await setup();
    expect(strategy).to.be.instanceOf(AuthenticationStrategy);
    expect(strategy.name).to.equal('local');
    expect(strategy.kinds).to.deep.equal(['password']);
    expect(strategy.interactive).to.equal(true);
  });

  describe('verify', () => {
    it('the right password gives the identity', async () => {
      const { strategy, alice } = await setup();
      expect(await strategy.verify(pw(LOGIN, PASSWORD), CTX)).to.deep.equal({ ok: true, identity: alice, method: 'password' });
    });

    it('passes the login to findByLogin as given', async () => {
      const { strategy, identities, alice } = await setup();
      const res = await strategy.verify(pw(' Alice@Example.com', PASSWORD), CTX);
      expect(identities.calls.findByLogin).to.deep.equal([' Alice@Example.com']);
      expect(res).to.deep.equal(INVALID);
      expect(await strategy.verify(pw('ALICE@example.com', PASSWORD), CTX)).to.deep.equal({ ok: true, identity: alice, method: 'password' });
    });

    it('a wrong password fails', async () => {
      const { strategy } = await setup();
      expect(await strategy.verify(pw(LOGIN, 'Wrong-Horse-9'), CTX)).to.deep.equal(INVALID);
    });

    it('an unknown login fails', async () => {
      const { strategy } = await setup();
      expect(await strategy.verify(pw('bob@example.com', PASSWORD), CTX)).to.deep.equal(INVALID);
    });

    it('a stored null or the expired marker fails', async () => {
      const { strategy, identities, passwords, alice } = await setup();
      await passwords.set(alice, EXPIRED_PASSWORD_MARKER);
      expect(await strategy.verify(pw(LOGIN, PASSWORD), CTX)).to.deep.equal(INVALID);
      expect(await strategy.verify(pw(LOGIN, EXPIRED_PASSWORD_MARKER), CTX)).to.deep.equal(INVALID);

      identities.add({ login: 'nopass@example.com' });
      expect(await strategy.verify(pw('nopass@example.com', PASSWORD), CTX)).to.deep.equal(INVALID);
    });

    it('login lengths 7 and 129 fail even when that exact password is stored', async () => {
      const { strategy, passwords, hasher, alice } = await setup();
      for (const password of ['a'.repeat(7), 'a'.repeat(129)]) {
        await passwords.set(alice, await hasher.hash(password));
        expect(await strategy.verify(pw(LOGIN, password), CTX), `length ${password.length}`).to.deep.equal(INVALID);
      }
      await passwords.set(alice, await hasher.hash('a'.repeat(128)));
      expect((await strategy.verify(pw(LOGIN, 'a'.repeat(128)), CTX)).ok).to.equal(true);
    });

    it('never trims the password', async () => {
      const { strategy, passwords, hasher, alice } = await setup();
      await passwords.set(alice, await hasher.hash('  Spaced-Out-9  '));
      expect((await strategy.verify(pw(LOGIN, '  Spaced-Out-9  '), CTX)).ok).to.equal(true);
      expect(await strategy.verify(pw(LOGIN, 'Spaced-Out-9'), CTX)).to.deep.equal(INVALID);
    });

    it('a credential of another kind is unsupported_credentials, without throwing', async () => {
      const { strategy } = await setup();
      expect(await strategy.verify({ kind: 'bearer', token: 'spt_x' }, CTX)).to.deep.equal({ ok: false, reason: 'unsupported_credentials' });
    });

    it('a password credential with non-string fields fails without throwing', async () => {
      const { strategy } = await setup();
      for (const c of [pw(42, PASSWORD), pw(LOGIN, 42), pw(undefined, undefined), pw({ toString: () => LOGIN }, PASSWORD), pw(LOGIN, [PASSWORD])]) {
        expect(await strategy.verify(c, CTX)).to.deep.equal(INVALID);
      }
      expect(await strategy.verify(null as unknown as Credentials, CTX)).to.deep.equal({ ok: false, reason: 'unsupported_credentials' });
    });
  });

  describe('rehash (A03)', () => {
    it('a hash under other argon2 parameters is replaced after a successful login', async () => {
      const { strategy, passwords, hasher, alice } = await setup();
      const old = await hasher.hashWith(PASSWORD, { argon2: { memoryCost: 4096, timeCost: 2, parallelism: 1 }, pepper: null });
      await passwords.set(alice, old);

      expect((await strategy.verify(pw(LOGIN, PASSWORD), CTX)).ok).to.equal(true);
      const stored = await passwords.get(alice);
      expect(stored).to.not.equal(old);
      expect(stored!.startsWith(ARGON2_DEFAULT_PREFIX), stored!).to.equal(true);
      expect(await hasher.verify(stored, PASSWORD)).to.equal(true);
    });

    it('a failed login does not rewrite it', async () => {
      const { strategy, passwords, hasher, alice } = await setup();
      const old = await hasher.hashWith(PASSWORD, { argon2: { memoryCost: 4096, timeCost: 2, parallelism: 1 }, pepper: null });
      await passwords.set(alice, old);
      passwords.writes.length = 0;

      expect(await strategy.verify(pw(LOGIN, 'Wrong-Horse-9'), CTX)).to.deep.equal(INVALID);
      expect(await passwords.get(alice)).to.equal(old);
      expect(passwords.writes).to.have.length(0);
    });

    it('a current hash is not rewritten', async () => {
      const { strategy, passwords } = await setup();
      expect((await strategy.verify(pw(LOGIN, PASSWORD), CTX)).ok).to.equal(true);
      expect(passwords.writes).to.have.length(0);
    });

    it('an unpeppered hash is rewritten under the current pepper', async () => {
      const { strategy, passwords, hasher, alice } = await setup({ pepper: PEPPER });
      await passwords.set(alice, await hasher.hashWith(PASSWORD, { pepper: null }));

      expect((await strategy.verify(pw(LOGIN, PASSWORD), CTX)).ok).to.equal(true);
      const stored = await passwords.get(alice);
      expect(stored!.startsWith(`$sp3$${ARGON2_DEFAULT_PREFIX}`), stored!).to.equal(true);
    });

    it('a hash under a previous pepper version logs in and is rehashed under the current one', async () => {
      const previous = { secret: 'strategy-old-pepper-0123456789', version: 2 };
      const { strategy, passwords, hasher, alice } = await setup({ pepper: { ...PEPPER, previous: [previous] } });
      await passwords.set(alice, await hasher.hashWith(PASSWORD, { pepper: previous }));

      expect(await strategy.verify(pw(LOGIN, PASSWORD), CTX)).to.deep.equal({ ok: true, identity: alice, method: 'password' });
      const stored = await passwords.get(alice);
      expect(stored!.startsWith(`$sp3$${ARGON2_DEFAULT_PREFIX}`), stored!).to.equal(true);
      expect(await hasher.verify(stored, PASSWORD)).to.equal(true);
    });

    it('the rehash is a compare-and-set over the hash the login verified, and reads the store once', async () => {
      const { strategy, passwords, hasher, alice } = await setup();
      const old = await hasher.hashWith(PASSWORD, { argon2: { memoryCost: 4096, timeCost: 2, parallelism: 1 }, pepper: null });
      await passwords.set(alice, old);
      passwords.sets.length = 0;
      passwords.gets.length = 0;

      expect((await strategy.verify(pw(LOGIN, PASSWORD), CTX)).ok).to.equal(true);
      expect(passwords.gets).to.have.length(1);
      expect(passwords.sets).to.have.length(1);
      expect(passwords.sets[0].expected).to.equal(old);
      expect(passwords.sets[0].hash).to.equal(await passwords.get(alice));
    });

    it('a failure to store the rehash does not fail the login and logs no secret', async () => {
      const { strategy, passwords, hasher, warnings, alice } = await setup();
      const old = await hasher.hashWith(PASSWORD, { argon2: { memoryCost: 4096, timeCost: 2, parallelism: 1 }, pepper: null });
      await passwords.set(alice, old);
      passwords.failSet = true;

      expect(await strategy.verify(pw(LOGIN, PASSWORD), CTX)).to.deep.equal({ ok: true, identity: alice, method: 'password' });
      expect(await passwords.get(alice)).to.equal(old);
      expect(warnings).to.have.length(1);
      const line = warnings[0];
      expect(line).to.contain('"errorName":"StoreDownError"');
      expect(line).to.not.contain('bindings');
      expect(line).to.not.contain(PASSWORD);
      expect(line).to.not.contain('$argon2');
      expect(line).to.not.contain(LOGIN);
    });
  });

  describe('rehash racing a credential change (A30)', () => {
    const OLD = 'Old-Password-1';
    const NEW = 'New-Password-2';

    /** Holds the next `hash` until the test opens the gate. */
    class GatedHasher extends Argon2PasswordHasher {
      private gate: Promise<void> | null = null;
      private open!: () => void;
      private reached!: () => void;
      public readonly held = new Promise<void>((r) => (this.reached = r));

      public holdNextHash(): () => void {
        this.gate = new Promise<void>((r) => (this.open = r));
        return () => this.open();
      }

      public async hash(password: string): Promise<string> {
        if (this.gate) {
          const g = this.gate;
          this.gate = null;
          this.reached();
          await g;
        }
        return super.hash(password);
      }
    }

    const FACTS: AuthnFacts = { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: CTX.now };

    /** Lets a test run another writer inside the store's compare-and-set, after every read the strategy makes. */
    class InterleavingPasswordStore extends MemoryPasswordCredentialStore {
      public interleave: (() => Promise<void>) | null = null;
      public readonly results: boolean[] = [];

      public async set(id: IdentityRef, hash: string, expected?: string | null): Promise<boolean> {
        const other = this.interleave;
        if (expected !== undefined && other) {
          this.interleave = null;
          await other();
        }
        const wrote = await super.set(id, hash, expected);
        if (expected !== undefined) this.results.push(wrote);
        return wrote;
      }
    }

    async function raceSetup() {
      const identities = new FakeIdentityStore();
      const passwords = new InterleavingPasswordStore();
      const sessions = new MemorySessionIssuer();
      const secrets = new MemorySecretStore();
      const { app, service, resets, warnings, ...built } = await startLocal({
        identities,
        passwords,
        sessions,
        secrets,
        throttle: new FakeBackoffThrottle(DEFAULT_THROTTLE),
        register: (c) => c.register(GatedHasher).as(PasswordHasher),
      });
      const hasher = built.hasher as GatedHasher;
      const strategy = await app.resolve(LocalPasswordStrategy);
      const alice = identities.add({ login: LOGIN });
      await passwords.set(alice, await hasher.hashWith(OLD, { argon2: { memoryCost: 4096, timeCost: 2, parallelism: 1 } }));
      return { hasher, strategy, service, resets, passwords, sessions, secrets, warnings, alice };
    }

    type RaceSetup = Awaited<ReturnType<typeof raceSetup>>;

    const paths: [string, (x: RaceSetup) => Promise<void>][] = [
      [
        'set',
        async (x) => {
          expect((await x.service.set(x.alice, NEW, CTX)).status).to.equal('set');
        },
      ],
      [
        'an admin expiry',
        async (x) => {
          await x.service.expire(x.alice, { cause: 'admin', actor: { type: 'user', id: 'admin-1' } }, CTX);
        },
      ],
      [
        'an aged expiry',
        async (x) => {
          await x.service.expire(x.alice, { cause: 'aged' }, CTX);
        },
      ],
      [
        'a change',
        async (x) => {
          const session = await x.sessions.issue(x.alice, FACTS);
          expect((await x.service.change(x.alice, OLD, NEW, session, CTX)).status).to.equal('changed');
        },
      ],
      [
        'a reset',
        async (x) => {
          const secret = await x.secrets.issue(x.alice, 'reset', 600);
          expect(await x.resets.redeemReset(LOGIN, secret, NEW, CTX)).to.deep.equal({ status: 'reset', purpose: 'reset' });
        },
      ],
    ];

    for (const [label, change] of paths) {
      it(`a login rehash that finishes after ${label} does not write the old password back`, async () => {
        const x = await raceSetup();
        const open = x.hasher.holdNextHash();
        const login = x.strategy.verify(pw(LOGIN, OLD), CTX);
        await x.hasher.held;
        await change(x);
        // A change writes by compare-and-set too; only the rehash's result counts here.
        x.passwords.results.length = 0;
        const changed = await x.passwords.get(x.alice);
        open();

        expect((await login).ok).to.equal(true);
        expect(await x.passwords.get(x.alice)).to.equal(changed);
        expect(await x.hasher.verify(await x.passwords.get(x.alice), OLD), 'the old password stays dead').to.equal(false);
        expect(await x.strategy.verify(pw(LOGIN, OLD), CTX)).to.deep.equal(INVALID);
        expect(x.passwords.results, 'the rehash lost its compare-and-set').to.deep.equal([false]);
      });

      it(`${label} that lands inside the rehash's compare-and-set wins, and the login still succeeds`, async () => {
        const x = await raceSetup();
        let changed: string | null = null;
        x.passwords.interleave = async () => {
          await change(x);
          x.passwords.results.length = 0;
          changed = await x.passwords.get(x.alice);
        };

        expect((await x.strategy.verify(pw(LOGIN, OLD), CTX)).ok).to.equal(true);
        expect(changed).to.be.a('string');
        expect(await x.passwords.get(x.alice)).to.equal(changed);
        expect(x.passwords.results).to.deep.equal([false]);
        expect(x.warnings.filter((line) => line.includes('rehash')), 'a lost race is not a store failure').to.deep.equal([]);
        expect(await x.strategy.verify(pw(LOGIN, OLD), CTX)).to.deep.equal(INVALID);
      });
    }

    it('without a concurrent writer the rehash wins its compare-and-set', async () => {
      const x = await raceSetup();
      const before = await x.passwords.get(x.alice);
      expect((await x.strategy.verify(pw(LOGIN, OLD), CTX)).ok).to.equal(true);
      expect(x.passwords.results).to.deep.equal([true]);
      expect(await x.passwords.get(x.alice)).to.not.equal(before);
      expect(await x.hasher.verify(await x.passwords.get(x.alice), OLD)).to.equal(true);
    });
  });

  describe('throttle keys (D7)', () => {
    it('only the account key, the normalised login: the core builds account-ip itself', async () => {
      const { strategy } = await setup();
      expect(strategy.throttleKeys(pw('  Alice@Example.COM ', PASSWORD), CTX)).to.deep.equal([{ kind: 'account', value: 'alice@example.com' }]);
    });

    it('NFKC-normalises the login', async () => {
      const { strategy } = await setup();
      const [account] = strategy.throttleKeys(pw('Ａlice', PASSWORD), CTX);
      expect(account).to.deep.equal({ kind: 'account', value: 'alice' });
    });

    it('the keys do not depend on the ip', async () => {
      const { strategy } = await setup();
      const { ip: _ip, ...noIp } = CTX;
      expect(strategy.throttleKeys(pw(LOGIN, PASSWORD), noIp)).to.deep.equal(strategy.throttleKeys(pw(LOGIN, PASSWORD), CTX));
    });

    it('no key contains the password', async () => {
      const { strategy } = await setup();
      const keys = strategy.throttleKeys(pw(LOGIN, 'Secret-Value-77'), CTX);
      expect(keys.some((k) => k.value.includes('Secret-Value-77'))).to.equal(false);
    });

    it('a non-password or malformed credential gives no keys and does not throw', async () => {
      const { strategy } = await setup();
      expect(strategy.throttleKeys({ kind: 'bearer', token: 'spt_x' }, CTX)).to.deep.equal([]);
      expect(strategy.throttleKeys(pw(42, PASSWORD), CTX)).to.deep.equal([]);
      expect(strategy.throttleKeys(null as unknown as Credentials, CTX)).to.deep.equal([]);
    });
  });

  describe('cost (A02)', () => {
    it('SR-04 unknown login costs a hash', async () => {
      const { strategy, hasher } = await setup();
      expect(await runs(hasher, () => strategy.verify(pw('bob@example.com', PASSWORD), CTX))).to.equal(1);
    });

    it('an unknown login still reads the credential store once, for a ref that matches no identity', async () => {
      const { strategy, passwords, identities, alice } = await setup();
      await strategy.verify(pw('bob@example.com', PASSWORD), CTX);
      await strategy.verify(pw('carol@example.com', PASSWORD), CTX);
      expect(passwords.gets).to.have.length(2);
      const [first, second] = passwords.gets;
      expect(first.type).to.equal('user');
      expect(first.id).to.not.equal(alice.id);
      expect(first.id).to.not.equal(second.id);
      expect((await identities.status(first)).exists).to.equal(false);
    });

    it('a known login reads the credential store once', async () => {
      const { strategy, passwords, alice } = await setup();
      await strategy.verify(pw(LOGIN, 'Wrong-Horse-9'), CTX);
      expect(passwords.gets).to.deep.equal([alice]);
    });

    it('resolving the strategy makes the dummy hash, so the first unknown login costs what a known one does', async () => {
      const order: string[] = [];
      const hashers: Argon2PasswordHasher[] = [];
      class WatchedHasher extends Argon2PasswordHasher {
        public async resolve(): Promise<void> {
          await super.resolve();
          hashers.push(this);
        }
        public async verify(stored: string | null, password: string): Promise<boolean> {
          order.push('verify');
          return super.verify(stored, password);
        }
      }
      class WatchedStore extends MemoryPasswordCredentialStore {
        public async get(id: IdentityRef): Promise<string | null> {
          order.push('get');
          return super.get(id);
        }
      }
      const identities = new FakeIdentityStore();
      const passwords = new WatchedStore();
      const app = await createTestApp({
        scope: 'child',
        bootstrap: false,
        schemas: [AUTHN_CONFIGURATION_SCHEMA, AUTHN_LOCAL_CONFIGURATION_SCHEMA],
        config: { authn: { local: {} } },
        register: (c) => {
          c.register(() => identities).as(IdentityStore);
          c.register(() => passwords).as(PasswordCredentialStore);
          c.register(WatchedHasher).as(PasswordHasher);
        },
      });

      const strategy = await app.resolve(LocalPasswordStrategy);
      expect(hashers).to.have.length(1);
      expect(hashers[0].stats.runs, 'the dummy hash').to.equal(1);

      expect(await runs(hashers[0], () => strategy.verify(pw('bob@example.com', PASSWORD), CTX))).to.equal(1);
      const unknown = order.splice(0);
      const alice = identities.add({ login: LOGIN });
      await passwords.set(alice, await hashers[0].hash(PASSWORD));
      expect(await runs(hashers[0], () => strategy.verify(pw(LOGIN, 'Wrong-Horse-9'), CTX))).to.equal(1);
      expect(unknown).to.deep.equal(['get', 'verify']).and.to.deep.equal(order);
    });

    it('every failing path costs exactly one argon2 verify; success adds a rehash only when needed', async () => {
      const { strategy, hasher, passwords, identities, alice } = await setup();
      identities.add({ login: 'nopass@example.com' });
      const cases: [string, Credentials, number][] = [
        ['wrong password', pw(LOGIN, 'Wrong-Horse-9'), 1],
        ['unknown login', pw('bob@example.com', PASSWORD), 1],
        ['no stored password', pw('nopass@example.com', PASSWORD), 1],
        ['too short', pw(LOGIN, 'short'), 1],
        ['too long', pw(LOGIN, 'x'.repeat(129)), 1],
        ['non-string fields', pw(42, 42), 1],
        ['other kind', { kind: 'bearer', token: 'spt_x' }, 1],
        ['right password', pw(LOGIN, PASSWORD), 1],
      ];
      for (const [label, c, expected] of cases) {
        expect(await runs(hasher, () => strategy.verify(c, CTX)), label).to.equal(expected);
      }

      await passwords.set(alice, EXPIRED_PASSWORD_MARKER);
      expect(await runs(hasher, () => strategy.verify(pw(LOGIN, PASSWORD), CTX)), 'expired').to.equal(1);

      await passwords.set(alice, await hasher.hashWith(PASSWORD, { argon2: { memoryCost: 4096, timeCost: 2, parallelism: 1 }, pepper: null }));
      expect(await runs(hasher, () => strategy.verify(pw(LOGIN, PASSWORD), CTX)), 'rehash').to.equal(2);
    });

    it('an unknown login takes about as long as a wrong password', async () => {
      const { strategy } = await setup();
      const unknown: number[] = [];
      const wrong: number[] = [];
      for (let i = 0; i < 3; i++) {
        unknown.push(await elapsedMs(() => strategy.verify(pw('bob@example.com', 'Wrong-Horse-9'), CTX)));
        wrong.push(await elapsedMs(() => strategy.verify(pw(LOGIN, 'Wrong-Horse-9'), CTX)));
      }
      const ratio = median3(unknown) / median3(wrong);
      expect(ratio, `unknown ${unknown} wrong ${wrong}`).to.be.within(0.5, 2);
    });
  });
});

describe('LocalPasswordStrategy boot checks', function () {
  this.timeout(60_000);
  afterEach(disposeTestApps);

  it('a policy rule that does not compile fails the strategy at boot', async () => {
    const app = await createTestApp({
      scope: 'child',
      bootstrap: false,
      schemas: [AUTHN_CONFIGURATION_SCHEMA, AUTHN_LOCAL_CONFIGURATION_SCHEMA],
      // Strict ajv refuses a format it does not know.
      config: { authn: { local: { policy: { rule: { type: 'string', format: 'email' } } } } },
      register: (c) => {
        c.register(() => new FakeIdentityStore()).as(IdentityStore);
        c.register(() => new MemoryPasswordCredentialStore()).as(PasswordCredentialStore);
      },
    });
    let error: unknown;
    try {
      await app.resolve(LocalPasswordStrategy);
    } catch (e) {
      error = e;
    }
    expect(error).to.be.instanceOf(InvalidOption);
    expect((error as Error).message).to.contain('authn.local.policy.rule');
  });
});
