import 'mocha';
import { expect } from 'chai';
import { AUTHN_CONFIGURATION_SCHEMA, AuthnService, IdentityStore, PrincipalFactory, SessionIssuer } from '@spinajs/authn';
import { THROTTLE_FLOWS } from '@spinajs/authn/contracts';
import { DEFAULT_THROTTLE, FakeIdentityStore, MemorySessionIssuer, RecordingPrincipalFactory } from '@spinajs/authn-testing';
import type { Class, IContainer } from '@spinajs/di';
import { InvalidOption } from '@spinajs/exceptions';

import { DbAuthnThrottle } from '../src/index.js';
import { checkAuthnConfig } from '@spinajs/authn/boot';
import { configurationViolations, createTestApp, disposeTestApps } from '@spinajs/testing';

const SCHEMAS = [AUTHN_CONFIGURATION_SCHEMA];
const SECRET = 'k'.repeat(40);
const bad = (authn: Record<string, unknown>) => configurationViolations({ schemas: SCHEMAS, config: { authn } });
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe('DbAuthnThrottle configuration', () => {
  afterEach(disposeTestApps);

  it('reads the schema defaults when authn.throttle is not configured', async () => {
    const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {}, env: 'test' });
    const throttle = await child.resolve(DbAuthnThrottle);
    const { resetAfterSeconds: _, ...limits } = DEFAULT_THROTTLE;
    expect(clone(throttle.params)).to.deep.eq(clone(limits));
  });

  it('takes explicit params as given, without a container', () => {
    const throttle = new DbAuthnThrottle(DEFAULT_THROTTLE);
    expect(throttle.params).to.eq(DEFAULT_THROTTLE);
  });

  it('refuses explicit params outside the schema ranges, in every flow, naming the key', () => {
    for (const flow of THROTTLE_FLOWS) {
      for (const [key, value] of [['free', -1], ['baseDelayMs', Number.NaN], ['maxDelayMs', 0]] as const) {
        const params = clone(DEFAULT_THROTTLE) as unknown as Record<string, Record<string, Record<string, unknown>>>;
        params[flow].account[key] = value;
        expect(() => new DbAuthnThrottle(params as never), `${flow}.${key}`).to.throw(InvalidOption, `authn.throttle.${flow}.account.${key}`);
      }
    }
  });

  it('names the bad key instead of merging or throwing from the reader', async () => {
    expect(await bad({ throttle: { logins: {} } })).to.include('authn.throttle.logins');
    expect(await bad({ throttle: { login: { acount: {} } } })).to.include('authn.throttle.login.acount');
    expect(await bad({ throttle: { login: { account: { free: -1, baseDelayMs: 1, maxDelayMs: 1 } } } })).to.include('authn.throttle.login.account.free');
    expect(await bad({ throttle: { global: { free: 1 } } })).to.include.members(['authn.throttle.global.baseDelayMs', 'authn.throttle.global.maxDelayMs']);
  });
});

describe('the authn service with its throttle in the database', () => {
  const COOKIE_SECRET = 'c'.repeat(48);

  afterEach(disposeTestApps);

  function bind(child: IContainer, base: Class<unknown>, name: string, value: unknown): void {
    const factory = { [name]: () => value }[name];
    child.register(factory).as(base);
  }

  async function app(env: string, throttle: Record<string, unknown>): Promise<IContainer> {
    const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { throttle, authn: { strategies: [] }, http: { cookie: { secret: COOKIE_SECRET } } }, env });
    bind(child, IdentityStore, 'HashKeyIdentityStore', new FakeIdentityStore());
    bind(child, PrincipalFactory, 'HashKeyPrincipalFactory', new RecordingPrincipalFactory());
    bind(child, SessionIssuer, 'HashKeySessionIssuer', new MemorySessionIssuer());
    return child;
  }

  async function bootError(env: string, throttle: Record<string, unknown>): Promise<unknown> {
    const child = await app(env, throttle);
    try {
      await child.resolve(AuthnService);
    } catch (e) {
      return e;
    }
    return undefined;
  }

  it('fails the boot in production without throttle.secret, naming the key', async () => {
    const error = await bootError('production', {});
    expect(error).to.be.instanceOf(InvalidOption);
    expect((error as Error).message).to.contain('throttle.secret');
  });

  it('reports the missing secret in authn:check-config', async () => {
    const findings = await checkAuthnConfig(await app('production', {}));
    expect(findings.filter((f) => f.topic === 'throttle')).to.have.length(1).and.to.have.nested.property('[0].message').that.contains('throttle.secret');
  });

  it('boots in production with it, and in test without', async () => {
    expect(await bootError('production', { secret: SECRET })).to.eq(undefined);
    expect(await bootError('test', {})).to.eq(undefined);
  });
});
