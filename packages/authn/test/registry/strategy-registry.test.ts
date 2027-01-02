import assert from 'node:assert/strict';
import 'mocha';
import type { IContainer } from '@spinajs/di';
import { ServiceNotFound } from '@spinajs/di';
import { FakeStrategy } from '@spinajs/authn-testing';
import { Configuration, InvalidConfiguration } from '@spinajs/configuration';
import { configurationOf, configurationViolations, createTestApp, disposeTestApps } from '@spinajs/testing';
import type { TestApp, TestAppOptions } from '@spinajs/testing';

import { AUTHN_CONFIGURATION_SCHEMA, AuthenticationStrategy, StrategyRegistry, isCredentialSelector } from '../../src/index.js';
import type { Credentials } from '../../src/index.js';
import { UncheckedConfiguration, bind } from '../behaviour/harness.js';

const token = (c: Credentials): string => String((c as { token?: unknown }).token);

/** A strategy that declines every credential; `extra` adds `accepts` or breaks a member. */
const strategy = (name: string, kinds: readonly string[], extra: object = {}): unknown =>
  Object.assign(new FakeStrategy({ name, kinds, interactive: false, keys: () => [], verify: () => ({ ok: false, reason: 'invalid_credentials' }) }), extra);

/** Every strategy of these cases, by the service name it is registered under. */
const SERVICES: Record<string, unknown> = {
  LocalPassword: strategy('local', ['password']),
  PrefixBearer: strategy('token', ['bearer'], { accepts: (c: Credentials) => token(c).startsWith('spt_') }),
  JwtBearer: strategy('jwt', ['bearer'], { accepts: (c: Credentials) => token(c).split('.').length === 3 }),
  PlainBearer: strategy('plain', ['bearer']),
  ThrowingBearer: strategy('throwing', ['bearer'], {
    accepts: () => {
      throw new Error('selector bug');
    },
  }),
  TruthyBearer: strategy('truthy', ['bearer'], { accepts: () => 'yes' }),
  RefusedConfigBearer: strategy('refused', ['bearer'], {
    accepts: () => {
      throw new InvalidConfiguration('Invalid configuration: authn.token.prefix', [], [{ path: 'authn.token.prefix', schema: 'test', message: 'refused' }]);
    },
  }),
  KeysMulti: strategy('keys', ['jws-assertion', 'http-signature']),
  KeysJws: strategy('keys-jws', ['jws-assertion']),
  NoKinds: strategy('none', []),
  BadKinds: strategy('bad-kinds', [], { kinds: 'password' }),
  LooseInteractive: strategy('loose', ['bearer'], { interactive: 'yes' }),
  NoStrategy: { name: 'broken', kinds: ['bearer'] },
};

class SelfRegistered extends FakeStrategy {
  constructor() {
    super({ name: 'self', kinds: ['password'], interactive: false, keys: () => [], verify: () => ({ ok: false, reason: 'invalid_credentials' }) });
  }
}

class NotAStrategy {}

const entry = (name: string, service: string) => ({ name, service });
const LOCAL = entry('local', 'LocalPassword');
const PLAIN = entry('plain', 'PlainBearer');
const TOKEN = entry('token', 'PrefixBearer');
const JWT = entry('jwt', 'JwtBearer');

const password: Credentials = { kind: 'password', login: 'alice', password: 'x' };
const bearer = (t: string): Credentials => ({ kind: 'bearer', token: t });
const withSchema = (authn: unknown) => ({ schemas: [AUTHN_CONFIGURATION_SCHEMA], config: { authn } });
const names = (listed: readonly AuthenticationStrategy[]): string[] => listed.map((s) => s.name);

function registerServices(c: IContainer): void {
  for (const [name, value] of Object.entries(SERVICES)) bind(c, AuthenticationStrategy, name, value);
  c.register(SelfRegistered).as(AuthenticationStrategy);
  c.register(NotAStrategy).asSelf();
}

const start = (options: TestAppOptions): Promise<TestApp> => createTestApp({ scope: 'child', bootstrap: false, register: registerServices, ...options });

const boot = async (strategies?: unknown): Promise<StrategyRegistry> => (await start(withSchema({ strategies }))).resolve(StrategyRegistry);

describe('StrategyRegistry', function () {
  this.timeout(15000);

  afterEach(disposeTestApps);

  describe('boot', () => {
    it('lists the configured strategies only, in the configured order', async () => {
      const listed = (await boot([TOKEN, LOCAL, entry('keys', 'KeysMulti')])).strategies();

      assert.deepStrictEqual(names(listed), ['token', 'local', 'keys']);
      assert.strictEqual(listed[1], SERVICES.LocalPassword);
      assert.ok(Object.isFrozen(listed));
    });

    it('lists the one instance that the container has of a strategy class', async () => {
      const app = await start(withSchema({ strategies: [entry('self', 'SelfRegistered')] }));

      assert.strictEqual((await app.resolve(StrategyRegistry)).strategies()[0], await app.resolve(SelfRegistered));
    });

    it('lists no strategy when authn.strategies is empty or unset', async () => {
      assert.deepStrictEqual((await boot([])).strategies(), []);
      assert.deepStrictEqual((await boot()).strategies(), []);
    });

    it('fails on an unknown service name, naming the entry and what is registered', async () => {
      const app = await start(withSchema({ strategies: [LOCAL, entry('ghost', 'NoSuchStrategy')] }));

      await assert.rejects(app.resolve(StrategyRegistry), (e: Error) => {
        assert.ok(e instanceof ServiceNotFound);
        assert.match(e.message, /^authn\.strategies entry "ghost": no AuthenticationStrategy is registered as service "NoSuchStrategy" \(registered: .*"LocalPassword".*\)$/);
        return true;
      });
      assert.ok(!app.container.Cache.has(StrategyRegistry));
    });

    const broken: [string, unknown[], RegExp][] = [
      ['a class that is not registered as an AuthenticationStrategy', [entry('stranger', 'NotAStrategy')], /no AuthenticationStrategy is registered as service "NotAStrategy"/],
      ['a name that differs from the name of the strategy', [entry('password', 'LocalPassword')], /"password".*"local"/],
      ['one service under two names', [LOCAL, entry('local-2', 'LocalPassword')], /"local-2"/],
      ['a strategy whose interactive is not a boolean', [entry('loose', 'LooseInteractive')], /"loose".*interactive/],
      ['a strategy without kinds', [entry('none', 'NoKinds')], /"none".*at least one credential kind/],
      ['a strategy with malformed kinds', [entry('bad-kinds', 'BadKinds')], /"bad-kinds".*at least one credential kind/],
      ['a service that is no strategy', [entry('broken', 'NoStrategy')], /"broken".*not an AuthenticationStrategy/],
    ];
    for (const [what, strategies, message] of broken) {
      it(`fails on ${what}`, async () => {
        await assert.rejects(boot(strategies), message);
      });
    }

    it('fails on an identical entry listed twice when the configuration skipped the schema', async () => {
      const app = await start({ configuration: UncheckedConfiguration });
      app.config.set('authn.strategies', [LOCAL, LOCAL]);

      await assert.rejects(app.resolve(StrategyRegistry), /authn\.strategies lists name "local" twice/);
    });

    it('reads the list of the container that resolves it, where a child lists a strategy of its parent beside its own', async () => {
      const parent = await start(withSchema({ strategies: [LOCAL] }));
      const inParent = await parent.resolve(StrategyRegistry);
      const child = parent.container.child();
      child.register(configurationOf({ authn: { strategies: [entry('child', 'ChildOnly'), LOCAL] } })).as(Configuration);
      bind(child, AuthenticationStrategy, 'ChildOnly', strategy('child', ['password']));
      await child.resolve(Configuration);

      assert.deepStrictEqual(names((await child.resolve(StrategyRegistry)).candidates(password)), ['child', 'local']);
      assert.deepStrictEqual(names(inParent.candidates(password)), ['local']);
    });

    it('throws when used before it is resolved', () => {
      const r = new StrategyRegistry();

      assert.throws(() => r.strategies(), /not resolved/);
      assert.throws(() => r.candidates(password), /not resolved/);
    });
  });

  describe('configuration shape', () => {
    const refused: [string, unknown, string][] = [
      // An app value replaces the shipped list, so the schema checks the string as the list itself.
      ['a string instead of a list', 'LocalPassword', 'authn.strategies'],
      ['an entry without a service', [{ name: 'local' }], 'authn.strategies.0.service'],
      ['an entry with an empty name', [entry('', 'LocalPassword')], 'authn.strategies.0.name'],
      ['a null entry', [null], 'authn.strategies.0'],
      ['the same name with two services', [LOCAL, entry('local', 'PlainBearer')], 'authn.strategies'],
    ];
    for (const [what, strategies, path] of refused) {
      it(`refuses ${what}, naming ${path}`, async () => {
        const violations = await configurationViolations(withSchema({ strategies }));

        assert.ok(violations.includes(path), violations.join());
      });
    }

    it('does not echo config values of a malformed entry', async () => {
      await assert.rejects(boot([LOCAL, { name: 'oops', options: { secret: 'hunter2-secret' } }]), (e: Error) => {
        assert.ok(e instanceof InvalidConfiguration);
        assert.doesNotMatch(e.message, /hunter2/);
        return true;
      });
    });
  });

  describe('candidates', () => {
    const cand = (r: StrategyRegistry, c: unknown): string[] => names(r.candidates(c as Credentials));

    it('lists the listed strategies for the credential kind, in list order', async () => {
      const r = await boot([LOCAL, PLAIN, TOKEN, entry('keys', 'KeysMulti'), entry('keys-jws', 'KeysJws')]);

      assert.deepStrictEqual(cand(r, password), ['local']);
      assert.deepStrictEqual(cand(r, bearer('spt_abc')), ['plain', 'token']);
      assert.deepStrictEqual(cand(r, { kind: 'jws-assertion', jws: 'x' }), ['keys', 'keys-jws']);
      assert.ok(Object.isFrozen(r.candidates(password)));
    });

    it('is empty when no listed strategy takes the kind, also when a registered one does', async () => {
      const r = await boot([LOCAL]);

      assert.deepStrictEqual(cand(r, bearer('spt_abc')), []);
      assert.deepStrictEqual(cand(r, { kind: 'kit-unknown' }), []);
    });

    it('leaves out a strategy whose accepts declines and keeps those without accepts', async () => {
      const r = await boot([TOKEN, JWT, PLAIN]);

      assert.deepStrictEqual(cand(r, bearer('spt_abc')), ['token', 'plain']);
      assert.deepStrictEqual(cand(r, bearer('a.b.c')), ['jwt', 'plain']);
      assert.deepStrictEqual(cand(r, bearer('opaque')), ['plain']);
    });

    it('treats a throwing or non-boolean accepts as a decline', async () => {
      const r = await boot([entry('throwing', 'ThrowingBearer'), entry('truthy', 'TruthyBearer')]);

      assert.deepStrictEqual(cand(r, bearer('x')), []);
    });

    // A refused configuration section must fail the request, not read as "not mine" and end in a quiet 401.
    it('lets an InvalidConfiguration thrown by accepts through', async () => {
      const r = await boot([PLAIN, entry('refused', 'RefusedConfigBearer')]);

      assert.throws(() => r.candidates(bearer('x')), InvalidConfiguration);
      assert.deepStrictEqual(cand(r, password), []);
    });

    it('is empty for malformed credentials', async () => {
      const r = await boot([LOCAL, PLAIN]);

      for (const malformed of [null, {}, { kind: 1 }]) assert.deepStrictEqual(cand(r, malformed), []);
    });
  });

  describe('isCredentialSelector', () => {
    it('is true only for objects with an accepts function', () => {
      assert.ok(isCredentialSelector(SERVICES.PrefixBearer));
      for (const other of [SERVICES.LocalPassword, { accepts: true }, null, undefined]) assert.ok(!isCredentialSelector(other));
    });
  });
});
