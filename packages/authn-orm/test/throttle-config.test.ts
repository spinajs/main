import 'mocha';
import { expect } from 'chai';
import { AUTHN_CONFIGURATION_SCHEMA, AuthnService, IdentityStore, PrincipalFactory, SessionIssuer } from '@spinajs/authn';
import { FakeIdentityStore, MemorySessionIssuer, RecordingPrincipalFactory } from '@spinajs/authn-testing';
import type { Class, IContainer } from '@spinajs/di';
import { InvalidOption } from '@spinajs/exceptions';

import '../src/index.js';
import { checkAuthnConfig } from '@spinajs/authn/boot';
import { createTestApp, disposeTestApps } from '@spinajs/testing';

const SCHEMAS = [AUTHN_CONFIGURATION_SCHEMA];
const SECRET = 'k'.repeat(40);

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
