import * as chai from 'chai';
import 'mocha';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { DI } from '@spinajs/di';
import { Configuration, InvalidConfiguration } from '@spinajs/configuration';

import { DEFAULT_THROTTLE } from '@spinajs/authn-testing';

import { AUTHN_CONFIGURATION_SCHEMA } from '../../src/index.js';
import { configuredChild, configurationOf, violationPaths } from '../behaviour/harness.js';

const expect = chai.expect;
const require = createRequire(import.meta.url);

type Json = Record<string, any>;

// The app validator's options (packages/configuration/src/configuration.ts initValidator).
function appAjv(): any {
  const Ajv = require('ajv');
  const ajv = new (Ajv.default ?? Ajv)({ logger: false, allErrors: true, removeAdditional: true, useDefaults: true, coerceTypes: true, $data: true });
  (require('ajv-merge-patch').default ?? require('ajv-merge-patch'))(ajv);
  (require('ajv-formats').default ?? require('ajv-formats'))(ajv);
  (require('ajv-keywords').default ?? require('ajv-keywords'))(ajv);
  ajv.addKeyword('$configurationModule');
  return ajv;
}

const ajv = appAjv();
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function check(config: Json): { ok: boolean; paths: string[]; config: Json } {
  const c = clone(config);
  const ok = ajv.validate(AUTHN_CONFIGURATION_SCHEMA, c) as boolean;
  return { ok, paths: ok ? [] : (ajv.errors as { instancePath: string }[]).map((e) => e.instancePath), config: c };
}

const BACKOFF = { free: 5, baseDelayMs: 1000, maxDelayMs: 60000 };

describe('authn configuration defaults', () => {
  it('come from the schema', () => {
    const { token: _token, keys: _keys, ...authn } = check({}).config;
    expect(authn).to.deep.eq({
      strategies: [],
      mfa: { policy: { service: 'DefaultMfaPolicy', force: false, forceForRoles: [], methods: ['password'] }, steps: [] },
      throttle: {
        login: { account: { free: 5, baseDelayMs: 1000, maxDelayMs: 60000 }, ip: { free: 20, baseDelayMs: 1000, maxDelayMs: 300000 } },
        mfa: { account: { free: 3, baseDelayMs: 1000, maxDelayMs: 300000 }, ip: { free: 20, baseDelayMs: 1000, maxDelayMs: 300000 } },
        reset: { account: { free: 1, baseDelayMs: 60000, maxDelayMs: 3600000 }, ip: { free: 5, baseDelayMs: 10000, maxDelayMs: 900000 } },
        reauth: { account: { free: 3, baseDelayMs: 1000, maxDelayMs: 300000 } },
        register: { account: { free: 3, baseDelayMs: 60000, maxDelayMs: 3600000 }, ip: { free: 10, baseDelayMs: 30000, maxDelayMs: 3600000 } },
        global: null,
      },
      freshAuth: { maxAgeSeconds: 300, requireMfa: false },
      linking: { jit: false, byVerifiedEmail: false },
      login: { requireVerifiedAddress: false },
      impersonation: { requirePassword: true, requireMfa: true, maxMinutes: 60, clockSkewSeconds: 30 },
      audit: { listenerTimeoutMs: 2000 },
      http: {},
      session: { expiration: { maxLifetime: 480 } },
      webhooks: [],
    });
  });

  it('are the throttle limits that @spinajs/authn-testing builds its fakes with', () => {
    const { resetAfterSeconds: _, ...limits } = DEFAULT_THROTTLE;
    expect(check({}).config.throttle).to.deep.eq(clone(limits));
  });
});

describe('authn schema (task 8 edits)', () => {
  it('names the MFA key path in full on a boot', async () => {
    const paths = await violationPaths(configuredChild({ authn: { mfa: { encryptionKey: { secret: {} } } } }));
    expect(paths).to.include('authn.mfa.encryptionKey.secret');
  });

  it('refuses the throttle keys that moved to the throttle section', () => {
    for (const moved of [{ service: 'DbThrottleStore' }, { maxRows: 5000 }, { resetAfterSeconds: 60 }]) expect(check({ throttle: moved }).paths, JSON.stringify(moved)).to.include('/throttle');
  });

  it('documents that the global key counts per flow', () => {
    expect(AUTHN_CONFIGURATION_SCHEMA.properties.throttle.properties.global.description).to.match(/per flow/);
  });

  it('takes the audit listener timeout, and no other audit key', () => {
    for (const bad of [0, 60001, 1.5]) expect(check({ audit: { listenerTimeoutMs: bad } }).paths, String(bad)).to.include('/audit/listenerTimeoutMs');
    expect(check({ audit: { disabled: ['AuthnAuditRecorder'] } }).paths).to.include('/audit');
    expect(check({ audit: {} }).config.audit).to.deep.eq({ listenerTimeoutMs: 2000 });
    expect(check({}).config.audit, 'an unset authn.audit').to.deep.eq({ listenerTimeoutMs: 2000 });
  });

  it('fills the fields a throttle key leaves out from its own defaults, and refuses a misspelt one', () => {
    const { ok, config } = check({ throttle: { login: { ip: { free: 5 } } } });
    expect(ok).to.eq(true);
    expect(config.throttle).to.deep.include({ login: { account: { free: 5, baseDelayMs: 1000, maxDelayMs: 60000 }, ip: { free: 5, baseDelayMs: 1000, maxDelayMs: 300000 } } });
    expect(check({ throttle: { login: { ip: { fre: 5 } } } }).ok).to.eq(false);
  });

  it('refuses a missing field on the keys without defaults, as the throttle reader does', () => {
    expect(check({ throttle: { global: { free: 2 } } }).paths).to.include('/throttle/global');
    expect(check({ throttle: { reauth: { ip: { free: 2 } } } }).paths).to.include('/throttle/reauth/ip');
    expect(check({ throttle: { global: BACKOFF } }).ok).to.eq(true);
  });

  it('accepts the session lifetime the impersonation service reads (minutes)', () => {
    expect(check({ session: { expiration: { maxLifetime: 480 } } }).ok).to.eq(true);
    expect(check({ session: { expiration: { maxLifetime: 0 } } }).paths).to.include('/session/expiration/maxLifetime');
  });

  it('defaults the absolute session lifetime to what authn-session ships: 480 minutes', () => {
    expect(check({}).config.session.expiration).to.deep.eq({ maxLifetime: 480 });
    expect(check({ session: { expiration: { service: 'AbsoluteExpiration', ttl: 5 } } }).config.session.expiration).to.deep.eq({ service: 'AbsoluteExpiration', ttl: 5, maxLifetime: 480 });
  });

  // Decision (task 1 hand-off): JSON Schema cannot tie a name to one service across items, and F6's contract pins
  // the refusal of a repeated name. Packages ship no entries, so a repeat comes from the app's own files.
  it('refuses a repeated strategy or step name, identical entries included', () => {
    const local = { name: 'local', service: 'LocalPasswordStrategy' };
    expect(check({ strategies: [local, { ...local }] }).paths).to.include('/strategies');
    const totp = { name: 'totp', service: 'TotpMfaStep' };
    expect(check({ mfa: { steps: [totp, { ...totp }] } }).paths).to.include('/mfa/steps');
  });
});

describe('authn schema registration', () => {
  for (const entry of ['@spinajs/authn', '@spinajs/authn/throttle']) it(`registers the authn schema when ${entry} is imported alone`, function () {
    this.timeout(60000);
    const code = `await import('${entry}'); const { DI } = await import('@spinajs/di'); console.log(JSON.stringify((DI.get(Array.ofType('__configurationSchema__')) ?? []).map((s) => s.$id)));`;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
    expect(run.status, run.stderr).to.eq(0);
    expect(run.stdout).to.contain(AUTHN_CONFIGURATION_SCHEMA.$id);
  });

  describe('with the package configs of the workspace', function () {
    // Loading every package config takes seconds.
    this.timeout(60000);
    const children: { dispose(): Promise<void> }[] = [];

    afterEach(async () => {
      for (const c of children.splice(0)) await c.dispose();
    });

    async function boot(values: Json): Promise<Configuration> {
      const child = DI.RootContainer.child();
      children.push(child);
      child.register(AUTHN_CONFIGURATION_SCHEMA).asValue('__configurationSchema__');
      child.register(configurationOf(values, 'production')).as(Configuration);
      return child.resolve(Configuration);
    }

    it('validates the shipped defaults without an error', async () => {
      const c = await boot({});
      expect(c.get('authn.throttle.login.account')).to.deep.eq(BACKOFF);
      expect(c.get('authn.audit.listenerTimeoutMs')).to.eq(2000);
      expect(c.get('authn.session.expiration.maxLifetime')).to.eq(480);
    });

    it('fails the boot of a config the schema refuses', async () => {
      let error: unknown;
      try {
        await boot({ authn: { session: { expiration: { maxLifetime: 0 } } } });
      } catch (e) {
        error = e;
      }
      expect(error, 'boot refused').to.be.instanceOf(InvalidConfiguration);
      expect(((error as InvalidConfiguration).validationExceptions ?? []).map((e) => e.instancePath)).to.include('/session/expiration/maxLifetime');
    });
  });
});
