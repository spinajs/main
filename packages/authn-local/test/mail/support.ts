import type { Class } from '@spinajs/di';
import type { AuthnContext, IdentityRef } from '@spinajs/authn/contracts';
import { FakeIdentityStore, MemoryPasswordCredentialStore, MemorySessionIssuer, RecordingEventListener } from '@spinajs/authn-testing';

import { AuthnMailDispatcher } from '../../src/mail/contracts.js';
import { CountingSecretStore, RecordingBackoffThrottle, RecordingMailer } from '../support/fakes.js';
import { startLocal } from '../support/local-app.js';
import type { LocalAppOptions } from '../support/local-app.js';

export const LOGIN = 'alice@example.com';
export const RESET_URL = 'https://app.example.com/password-reset';
export const ctx = (over: Partial<AuthnContext> = {}): AuthnContext => ({ now: new Date(), purpose: 'request', ip: '198.51.100.4', userAgent: 'mocha', ...over });

/** `dispatcher` is what the app registers as its `AuthnMailDispatcher`; without it the mails are delivered inline. */
export async function setup<D extends AuthnMailDispatcher = AuthnMailDispatcher>({ local, register, ...over }: LocalAppOptions = {}, dispatcher?: Class<D> | (() => D)) {
  const identities = new FakeIdentityStore();
  const passwords = new MemoryPasswordCredentialStore();
  const events = new RecordingEventListener();
  const secrets = new CountingSecretStore();
  const mailer = new RecordingMailer();
  const started = await startLocal({
    identities,
    passwords,
    sessions: new MemorySessionIssuer(),
    throttle: new RecordingBackoffThrottle(),
    secrets,
    mailer,
    events,
    local: { reset: { url: RESET_URL }, ...local },
    register: (c) => {
      if (dispatcher) c.register(dispatcher).as(AuthnMailDispatcher);
      return register?.(c);
    },
    ...over,
  });
  const alice: IdentityRef = identities.add({ login: LOGIN, email: LOGIN, name: 'Alice' });
  return { ...started, identities, passwords, events, secrets, mailer, alice, dispatcher: dispatcher && ((await started.app.resolve(AuthnMailDispatcher)) as D) };
}
