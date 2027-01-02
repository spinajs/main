import type { AuthnContext, AuthnFacts, IdentityRef } from '@spinajs/authn/contracts';
import { FakeIdentityStore, MemorySessionIssuer, RecordingEventListener } from '@spinajs/authn-testing';

import { AuthnMailDispatcher } from '../../src/mail/contracts.js';
import { CountingSecretStore, RecordingBackoffThrottle, RecordingDispatcher, RecordingMailer, RecordingTokenService, WatchedPasswordStore } from './fakes.js';
import { startLocal } from './local-app.js';
import type { LocalAppOptions } from './local-app.js';

export const LOGIN = 'alice@example.com';
export const OLD = 'Old-Password-1';
export const NEW = 'New-Password-2';
export const RESET_URL = 'https://app.example.com/password-reset';
/** For a suite that puts its requests at set instants. */
export const NOW = new Date('2026-10-03T12:00:00Z');

export const ctx = (over: Partial<AuthnContext> = {}): AuthnContext => ({ now: new Date(), purpose: 'request', ip: '198.51.100.4', userAgent: 'mocha', ...over });
export const facts = (impersonator?: IdentityRef): AuthnFacts => ({ method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date(), ...(impersonator ? { impersonator } : {}) });

export interface SetupOptions extends LocalAppOptions {
  readonly identities?: FakeIdentityStore;
  readonly sessions?: MemorySessionIssuer;
  /** Alice's password; she has none without it. */
  readonly password?: string;
}

/** `startLocal` over the recording fakes, with alice, who holds one API token. The answer holds the fakes: a mailer or a sink that a test gives is its own. */
export async function setup({ local, register, password, identities = new FakeIdentityStore(), sessions = new MemorySessionIssuer(), ...over }: SetupOptions = {}) {
  const fakes = {
    identities,
    sessions,
    passwords: new WatchedPasswordStore(),
    throttle: new RecordingBackoffThrottle(),
    tokens: new RecordingTokenService(),
    secrets: new CountingSecretStore(),
    mailer: new RecordingMailer(),
    events: new RecordingEventListener(),
  };
  const started = await startLocal({
    ...fakes,
    ...over,
    local: { reset: { url: RESET_URL }, ...local },
    register: (c) => {
      if (!over.dispatcher) c.register(RecordingDispatcher).as(AuthnMailDispatcher);
      return register?.(c);
    },
  });

  const alice = identities.add({ login: LOGIN, email: LOGIN, name: 'Alice' });
  await fakes.tokens.create(alice, { name: 'ci', kind: 'pat', expiresAt: new Date(Date.now() + 86_400_000) }, ctx());
  if (password) {
    await fakes.passwords.set(alice, await started.hasher.hash(password));
    fakes.passwords.forget();
  }
  return { ...started, ...fakes, dispatcher: await started.app.resolve(RecordingDispatcher), alice };
}
