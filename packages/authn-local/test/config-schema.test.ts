import 'mocha';
import { expect } from 'chai';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AUTHN_LOCAL_CONFIGURATION_SCHEMA } from '../src/schema.js';
import { DI } from '@spinajs/di';

import authnLocal from '../src/config/authn-local.js';
import { rejection } from './support/fakes.js';
import { localApp, SCHEMAS, violations } from './support/local-app.js';
import { createTestApp, disposeTestApps } from '@spinajs/testing';
import { InvalidConfiguration } from '@spinajs/configuration';

/** `authn.local.policy.blocklist` of the built shipped config, loaded in a fresh process under `env`. */
function shippedBlocklistUnder(env: Record<string, string>): unknown {
  const file = pathToFileURL(join(process.cwd(), 'lib', 'config', 'authn-local.js')).href;
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'APP_ENV' && k !== 'NODE_ENV' && k !== 'NODE_OPTIONS'));
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(file)}); process.stdout.write(JSON.stringify(m.default.authn.local.policy.blocklist));`], {
    env: { ...base, ...env },
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (run.status !== 0) throw new Error(`loading the shipped config failed: ${run.stderr}`);
  return JSON.parse(run.stdout) as unknown;
}

describe('authn.local through the schema', function () {
  this.timeout(30000);
  afterEach(disposeTestApps);

  describe('defaults', () => {
    it('registers the authn.local fragment at import', () => {
      expect(AUTHN_LOCAL_CONFIGURATION_SCHEMA.$configurationModule).to.eq('authn.local');
      expect(DI.get(Array.ofType<unknown>('__configurationSchema__'))).to.include(AUTHN_LOCAL_CONFIGURATION_SCHEMA);
    });

    // The single authn schema filled authn.local only when the app named it; the fragment is there only with authn-local.
    it('with no user config, the effective authn.local equals what the former single authn schema filled for authn.local: {}', async () => {
      const expected = {
        hasher: { maxQueue: 64 },
        pepper: { secret: null, version: 1, previous: [] },
        legacyHashes: [],
        policy: { minLength: 8, maxLength: 128, rule: null, blocklist: null, similarity: true },
        hibp: { url: 'https://api.pwnedpasswords.com/range/', timeoutMs: 2000 },
        generator: { length: 16, characters: ['abcdefghijklmnopqrstuvwxyz', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', '0123456789'] },
        reset: { ttlSeconds: 3600, url: '', revokeTokens: true },
        invite: { ttlSeconds: 900 },
        verify: { ttlSeconds: 86400, url: '' },
        emailCode: { ttlSeconds: 600 },
        expiration: { enabled: false, maxAgeDays: 31 },
        mail: { delivery: 'queue' },
      };
      expect((await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} })).config.get('authn.local')).to.deep.eq(expected);
      expect((await localApp({})).app.config.get('authn.local')).to.deep.eq(expected);
    });

    // The shipped config is evaluated once per process, so each env gets its own process.
    for (const [label, env, expected] of [
      ['production', { APP_ENV: 'production' }, 'HibpPasswordBlocklist'],
      ['staging', { APP_ENV: 'staging' }, 'HibpPasswordBlocklist'],
      ['NODE_ENV production', { NODE_ENV: 'production' }, 'HibpPasswordBlocklist'],
      ['development', { APP_ENV: 'development' }, null],
      ['test', { APP_ENV: 'test' }, null],
      ['no env named, which the configuration loads as development', {}, null],
    ] as const) {
      it(`ships ${String(expected)} as authn.local.policy.blocklist under ${label} (D3)`, () => {
        expect(shippedBlocklistUnder(env)).to.eq(expected);
      });
    }

    it('ships AuthnMailJob on its own queue connection and lists the job directory', () => {
      expect(authnLocal.queue.routing.AuthnMailJob).to.deep.eq({ connection: 'authn-mail' });
      expect(authnLocal.queue.connections.map((c) => c.name)).to.include('authn-mail');
      expect(authnLocal.system.dirs.jobs.every((d) => /queue$/.test(d))).to.eq(true);
    });

    it('fills a partial generator and keeps a configured value', async () => {
      const { app } = await localApp({ generator: { length: 20 } });
      expect(app.config.get('authn.local.generator.length')).to.eq(20);
      expect(app.config.get('authn.local.generator.characters')).to.have.length(3);
    });
  });

  describe('violations', () => {
    it('names the bad key', async () => {
      const cases: [Record<string, unknown>, string][] = [
        [{ hasher: { maxConcurrent: 0 } }, 'authn.local.hasher.maxConcurrent'],
        [{ hasher: { maxConcurrent: 1.5 } }, 'authn.local.hasher.maxConcurrent'],
        [{ hasher: { maxQueue: -1 } }, 'authn.local.hasher.maxQueue'],
        [{ hasher: { maxQueue: 1.5 } }, 'authn.local.hasher.maxQueue'],
        [{ hasher: { cost: 4 } }, 'authn.local.hasher.cost'],
        [{ pepper: { secret: '', version: 1 } }, 'authn.local.pepper.secret'],
        [{ pepper: { secret: 'x', version: 0 } }, 'authn.local.pepper.version'],
        [{ pepper: { secret: 'x', version: 1_000_000_000 } }, 'authn.local.pepper.version'],
        [{ pepper: { secret: 'x', version: 1, previous: [{ secret: 'y', version: 1_000_000_000 }] } }, 'authn.local.pepper.previous.0.version'],
        [{ pepper: { secret: 'x', version: 3, previous: [{ secret: 'y', version: 1 }, { secret: 'z', version: 1 }] } }, 'authn.local.pepper.previous'],
        [{ pepper: { secret: 'x', previous: [{ secret: '', version: 1 }] } }, 'authn.local.pepper.previous.0.secret'],
        [{ policy: { minLength: 7 } }, 'authn.local.policy.minLength'],
        [{ policy: { minLength: 129 } }, 'authn.local.policy.minLength'],
        [{ policy: { maxLength: 129 } }, 'authn.local.policy.maxLength'],
        [{ policy: { minLength: 20, maxLength: 10 } }, 'authn.local.policy.maxLength'],
        [{ policy: { rule: 'a-string' } }, 'authn.local.policy.rule'],
        [{ generator: { length: 0 } }, 'authn.local.generator.length'],
        [{ generator: { characters: [] } }, 'authn.local.generator.characters'],
        [{ reset: { ttlSeconds: 0 } }, 'authn.local.reset.ttlSeconds'],
        // Not coerced: a null or 'false' would otherwise keep every API token alive after a reset.
        [{ reset: { revokeTokens: null } }, 'authn.local.reset.revokeTokens'],
        [{ reset: { revokeTokens: 'false' } }, 'authn.local.reset.revokeTokens'],
        [{ reset: { revokeTokens: 'true' } }, 'authn.local.reset.revokeTokens'],
        [{ reset: { revokeTokens: 0 } }, 'authn.local.reset.revokeTokens'],
        [{ invite: { ttlSeconds: 0 } }, 'authn.local.invite.ttlSeconds'],
        [{ emailCode: { ttlSeconds: 0 } }, 'authn.local.emailCode.ttlSeconds'],
        [{ expiration: { maxAgeDays: 0 } }, 'authn.local.expiration.maxAgeDays'],
        [{ expiration: { maxAgeDays: -3 } }, 'authn.local.expiration.maxAgeDays'],
        [{ mail: { delivery: 'smtp' } }, 'authn.local.mail.delivery'],
        [{ mail: { delivery: null } }, 'authn.local.mail.delivery'],
        [{ mail: { transport: 'queue' } }, 'authn.local.mail.transport'],
      ];
      for (const [local, path] of cases) expect(await violations(local), JSON.stringify(local)).to.include(path);
    });

    it('refuses argon2 cost keys under hasher (H30), a maxConcurrent that is no number and short lengths', async () => {
      for (const key of ['memoryCost', 'timeCost', 'parallelism', 'hashLength', 'saltLength', 'type']) {
        expect(await violations({ hasher: { service: 'Argon2PasswordHasher', [key]: 1 } }), key).to.include(`authn.local.hasher.${key}`);
      }
      for (const maxConcurrent of ['eight', { n: 8 }]) expect(await violations({ hasher: { maxConcurrent } }), JSON.stringify(maxConcurrent)).to.include('authn.local.hasher.maxConcurrent');
      expect(await violations({ policy: { minLength: 0 } })).to.include('authn.local.policy.minLength');
      expect(await violations({ policy: { maxLength: 7 } })).to.include('authn.local.policy.maxLength');
    });

    it('takes previous peppers as { secret, version } with distinct versions, the implicit version 1 included (D9)', async () => {
      expect(await violations({ pepper: { secret: null, version: 1, previous: [] } })).to.deep.eq([]);
      expect(await violations({ pepper: { secret: 'x', version: 999999999 } })).to.deep.eq([]);
      expect(await violations({ pepper: { secret: 'x', version: 3, previous: [{ secret: 'y', version: 2 }, { secret: 'z', version: 1 }] } })).to.deep.eq([]);
      expect(await violations({ pepper: { secret: 'x', previous: [{ secret: 'y' }] } })).to.include('authn.local.pepper.previous.0.version');
      expect(await violations({ pepper: { secret: 'x', previous: [{ secret: 'y', version: 0 }] } })).to.include('authn.local.pepper.previous.0.version');
      expect(await violations({ pepper: { secret: 'x', version: 2, previous: [{ secret: 'y', version: 2 }] } })).to.include('authn.local.pepper.previous.0.version');
      expect(await violations({ pepper: { secret: 'x', previous: [{ secret: 'y', version: 1 }] } })).to.include('authn.local.pepper.previous.0.version');
    });

    it('reads a pepper without a secret as no pepper', async () => {
      const { app } = await localApp({ pepper: { version: 2 } });
      expect(app.config.get('authn.local.pepper')).to.deep.eq({ secret: null, version: 2, previous: [] });
    });

    it('coerces a numeric string, as the app validator does', async () => {
      const { app } = await localApp({ hasher: { maxConcurrent: '4' } });
      expect(app.config.get('authn.local.hasher.maxConcurrent')).to.eq(4);
    });

    it('accepts equal bounds, a fractional expiry and a rotation', async () => {
      expect(await violations({ policy: { minLength: 12, maxLength: 12 } })).to.deep.eq([]);
      expect(await violations({ expiration: { enabled: true, maxAgeDays: 0.5 } })).to.deep.eq([]);
      expect(await violations({ pepper: { secret: 'x', version: 2, previous: [{ secret: 'y', version: 1 }] } })).to.deep.eq([]);
      expect(await violations({ policy: { minLength: 12, maxLength: 64 } })).to.deep.eq([]);
    });

    it('refuses a misspelt pepper key and names it, never its value', async () => {
      const VALUE = 'a-real-pepper';
      const cases: [Record<string, unknown>, string][] = [
        [{ secret: null, secert: VALUE }, 'authn.local.pepper.secert'],
        [{ secret: VALUE, verison: 2 }, 'authn.local.pepper.verison'],
        [{ secret: VALUE, version: 2, previus: [{ secret: VALUE, version: 1 }] }, 'authn.local.pepper.previus'],
        [{ secret: VALUE, version: 2, previous: [{ secret: VALUE, version: 1, secert: VALUE }] }, 'authn.local.pepper.previous.0.secert'],
      ];
      for (const [pepper, path] of cases) {
        const refusal = await rejection(localApp({ pepper }));
        if (!(refusal instanceof InvalidConfiguration)) throw new Error(`${path} was accepted`);
        expect(refusal.message).to.include(`${path} property name is invalid`);
        expect(refusal.message + JSON.stringify([refusal.violations, refusal.validationExceptions]), path).to.not.include(VALUE);
      }
    });
  });
});
