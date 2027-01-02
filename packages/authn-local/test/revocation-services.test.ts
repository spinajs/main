import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';
import { AuthnThrottle, IdentityStore, PasswordCredentialStore, PasswordService, SecretStore, SessionIssuer, TokenService } from '@spinajs/authn/contracts';
import type { AuthnContext, AuthnFacts, IdentityRef } from '@spinajs/authn/contracts';
import { DEFAULT_THROTTLE, FakeBackoffThrottle, FakeIdentityStore, MemoryPasswordCredentialStore, MemorySecretStore, MemorySessionIssuer } from '@spinajs/authn-testing';
import { createTestApp, disposeTestApps } from '@spinajs/testing';

import { EXPIRED_PASSWORD_MARKER } from '../src/hasher.js';
import { AUTHN_LOCAL_CONFIGURATION_SCHEMA } from '../src/schema.js';
import { LocalPasswordResetService } from '../src/password-reset.js';
import { LocalPasswordService } from '../src/service.js';
import { RecordingTokenService } from './recording-token-service.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const STORED = 'stored-hash';
const NEW = 'New-Password-2';
const LOGIN = 'alice@example.com';
const ctx = (): AuthnContext => ({ now: new Date(), purpose: 'request', ip: '198.51.100.4' });
const ACTOR = { type: 'system', id: 'cli' };

/** What the config of an installed authn-token brings, imported or not. */
const TOKEN_PACKAGE = { token: { generation: { service: 'SecureRandomTokenProvider' } } };

class TestThrottle extends FakeBackoffThrottle {
  constructor() {
    super(DEFAULT_THROTTLE);
  }
}

interface Process {
  readonly sessions?: boolean;
  readonly tokens?: boolean;
  readonly authn?: Record<string, unknown>;
}

/** A process that imported authn-session and authn-token only when `sessions` and `tokens` say so. */
async function boot({ sessions = true, tokens = false, authn = {} }: Process) {
  const app = await createTestApp({
    scope: 'child',
    bootstrap: false,
    schemas: [AUTHN_CONFIGURATION_SCHEMA, AUTHN_LOCAL_CONFIGURATION_SCHEMA],
    config: { authn: { local: {}, ...authn } },
    register: (c) => {
      c.register(FakeIdentityStore).as(IdentityStore);
      c.register(MemoryPasswordCredentialStore).as(PasswordCredentialStore);
      c.register(MemorySecretStore).as(SecretStore);
      c.register(TestThrottle).as(AuthnThrottle);
      if (sessions) c.register(MemorySessionIssuer).as(SessionIssuer);
      if (tokens) c.register(RecordingTokenService).as(TokenService);
    },
  });
  const passwords = (await app.resolve(PasswordCredentialStore)) as MemoryPasswordCredentialStore;
  const secrets = (await app.resolve(SecretStore)) as MemorySecretStore;
  const id: IdentityRef = ((await app.resolve(IdentityStore)) as FakeIdentityStore).add({ login: LOGIN });
  await passwords.set(id, STORED);
  return { app, id, passwords, secrets, service: await app.resolve(LocalPasswordService), resets: await app.resolve(LocalPasswordResetService) };
}

describe('the password services in a process that cannot end sessions or tokens', function () {
  this.timeout(30000);
  afterEach(disposeTestApps);

  for (const [label, given, missing] of [
    ['authn-session is not imported', { sessions: false }, '@spinajs/authn-session'],
    ['authn-token is installed but not imported', { authn: TOKEN_PACKAGE }, '@spinajs/authn-token'],
  ] as const) {
    describe(label, () => {
      it('set() names the import and keeps the stored password', async () => {
        const x = await boot(given);
        await expect(x.service.set(x.id, NEW, ctx(), { actor: ACTOR })).to.be.rejectedWith(missing);
        expect(await x.passwords.get(x.id)).to.equal(STORED);
      });

      it('an admin expiry names the import and keeps the stored password', async () => {
        const x = await boot(given);
        await expect(x.service.expire(x.id, { cause: 'admin', actor: ACTOR }, ctx())).to.be.rejectedWith(missing);
        expect(await x.passwords.get(x.id)).to.equal(STORED);
      });

      it('redeemReset() names the import, for an unknown login too, and spends no secret', async () => {
        const x = await boot(given);
        const secret = await x.secrets.issue(x.id, 'reset', 3600);
        await expect(x.resets.redeemReset(LOGIN, secret, NEW, ctx())).to.be.rejectedWith(missing);
        await expect(x.resets.redeemReset('nobody@example.com', secret, NEW, ctx())).to.be.rejectedWith(missing);
        expect(await x.passwords.get(x.id)).to.equal(STORED);
        expect(await x.secrets.redeem(x.id, 'reset', secret)).to.equal(true);
      });
    });
  }

  it('an aged expiry names authn-session when it is not imported and keeps the stored password', async () => {
    const x = await boot({ sessions: false });
    await expect(x.service.expire(x.id, { cause: 'aged' }, ctx())).to.be.rejectedWith('@spinajs/authn-session');
    expect(await x.passwords.get(x.id)).to.equal(STORED);
  });

  it('an aged expiry, which keeps tokens, needs no authn-token', async () => {
    const x = await boot({ authn: TOKEN_PACKAGE });
    await x.service.expire(x.id, { cause: 'aged' }, ctx());
    expect(await x.passwords.get(x.id)).to.equal(EXPIRED_PASSWORD_MARKER);
  });

  it('set() stores the password of an identity that was just created, which has nothing to end', async () => {
    const x = await boot({ sessions: false, authn: TOKEN_PACKAGE });
    expect(await x.service.set(x.id, NEW, ctx(), { newIdentity: true })).to.deep.equal({ status: 'set' });
    expect(await x.passwords.get(x.id)).to.not.equal(STORED);
  });

  for (const [label, given] of [
    ['authn-token is not installed', {}],
    ['authn.local.reset.revokeTokens is false', { authn: { ...TOKEN_PACKAGE, local: { reset: { revokeTokens: false } } } }],
    ['authn-token is imported', { tokens: true, authn: TOKEN_PACKAGE }],
  ] as const) {
    it(`set() stores the password when ${label}`, async () => {
      const x = await boot(given);
      expect(await x.service.set(x.id, NEW, ctx())).to.deep.equal({ status: 'set' });
      expect(await x.passwords.get(x.id)).to.not.equal(STORED);
    });
  }

  it('a child container with its own session and token services ends what they hold, not what the parent holds', async () => {
    const x = await boot({ tokens: true });
    const parentSessions = (await x.app.resolve(SessionIssuer)) as MemorySessionIssuer;
    const parentTokens = (await x.app.resolve(TokenService)) as RecordingTokenService;
    const facts: AuthnFacts = { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date() };
    const kept = await parentSessions.issue(x.id, facts);

    const child = x.app.container.child();
    const sessions = new MemorySessionIssuer();
    const tokens = new RecordingTokenService();
    child.register(() => sessions).as(SessionIssuer);
    child.register(() => tokens).as(TokenService);
    child.register(LocalPasswordService).as(PasswordService);
    const ended = await sessions.issue(x.id, facts);

    expect(await (await child.resolve(PasswordService)).set(x.id, NEW, ctx())).to.deep.equal({ status: 'set' });
    expect(await sessions.restore(ended.id)).to.equal(null);
    expect(await parentSessions.restore(kept.id)).to.not.equal(null);
    expect([tokens.calls.length, parentTokens.calls.length]).to.deep.equal([1, 0]);
  });
});
