import type { Class } from '@spinajs/di';
import { IdentityAddressChange } from '@spinajs/authn/contracts';
import type { AuthnContext, IdentityRef } from '@spinajs/authn/contracts';
import { DEFAULT_THROTTLE, FakeBackoffThrottle, FakeIdentityStore, MemoryPasswordCredentialStore, MemorySecretStore, MemorySessionIssuer, RecordingEventListener } from '@spinajs/authn-testing';

import { PasswordMail, PasswordMailer } from '../../src/mailer.js';
import { AuthnMailDispatcher } from '../../src/mail/contracts.js';
import type { AuthnMailRequest } from '../../src/mail/contracts.js';
import { InlineAuthnMailDispatcher } from '../../src/mail/inline.js';
import { startLocal } from '../support/local-app.js';
import type { LocalAppOptions } from '../support/local-app.js';

export const LOGIN = 'alice@example.com';
export const RESET_URL = 'https://app.example.com/password-reset';
export const ctx = (over: Partial<AuthnContext> = {}): AuthnContext => ({ now: new Date(), purpose: 'request', ip: '198.51.100.4', userAgent: 'mocha', ...over });

export class RecordingMailer extends PasswordMailer {
  public readonly mails: PasswordMail[] = [];
  public async send(mail: PasswordMail): Promise<void> {
    this.mails.push(mail);
  }
}

/** Confirms the pending address it holds, for any identity, and keeps it. */
export class PendingAddress extends IdentityAddressChange {
  public readonly confirmed: { id: IdentityRef; address: string; at: Date }[] = [];
  public refuse = false;
  constructor(public address: string | null = null) {
    super();
  }
  public async pending(): Promise<string | null> {
    return this.address;
  }
  public async confirm(id: IdentityRef, address: string, at: Date): Promise<boolean> {
    this.confirmed.push({ id, address, at });
    return !this.refuse && this.address === address;
  }
}

/** Delivers in this process and records each request. */
export class RecordingDispatcher extends InlineAuthnMailDispatcher {
  public readonly requests: AuthnMailRequest[] = [];
  public async dispatch(request: AuthnMailRequest): Promise<void> {
    this.requests.push(request);
    await super.dispatch(request);
  }
}

/** `dispatcher` is the `AuthnMailDispatcher` of the app, which the configuration names; without it the mails are delivered inline. */
export async function setup<D extends AuthnMailDispatcher = AuthnMailDispatcher>({ local, register, ...over }: LocalAppOptions = {}, dispatcher?: Class<D> | (() => D)) {
  const identities = new FakeIdentityStore();
  const passwords = new MemoryPasswordCredentialStore();
  const events = new RecordingEventListener();
  const secrets = new MemorySecretStore();
  const mailer = new RecordingMailer();
  const started = await startLocal({
    identities,
    passwords,
    sessions: new MemorySessionIssuer(),
    throttle: new FakeBackoffThrottle(DEFAULT_THROTTLE),
    secrets,
    mailer,
    events,
    local: { reset: { url: RESET_URL }, ...(dispatcher && { mail: { delivery: dispatcher.name } }), ...local },
    register: (c) => {
      if (dispatcher) c.register(dispatcher).as(AuthnMailDispatcher);
      return register?.(c);
    },
    ...over,
  });
  const alice: IdentityRef = identities.add({ login: LOGIN, email: LOGIN, name: 'Alice' });
  return { ...started, identities, passwords, events, secrets, mailer, alice, dispatcher: dispatcher && ((await started.app.resolve(AuthnMailDispatcher)) as D) };
}
