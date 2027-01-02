import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Hooks } from '@spinajs/hooks';
import { AddressVerificationService, AuthnEventListener, AuthnThrottle, IdentityAddressChange, IdentityAddressVerifier, IdentityStore, PasswordCredentialStore, PasswordResetService, PasswordService, SecretStore, SessionIssuer } from '@spinajs/authn/contracts';
import { DEFAULT_THROTTLE, FakeBackoffThrottle, MemorySecretStore, MemorySessionIssuer, RecordingEventListener } from '@spinajs/authn-testing';
import { AuthnMailRequests, LocalAddressVerificationService, LocalPasswordResetService, LocalPasswordService, LocalPasswordStrategy, PasswordAgeSource, PasswordHasher, PasswordMailer } from '@spinajs/authn-local';
import type { PasswordMail } from '@spinajs/authn-local';
import { createTestApp } from '@spinajs/testing';

import { UserAddressChange, UserAddressVerifier, UserIdentityStore, UserPasswordAgeSource, UserPasswordStore } from '../../src/index.js';

export class RecordingMailer extends PasswordMailer {
  public readonly mails: PasswordMail[] = [];
  public async send(mail: PasswordMail): Promise<void> {
    this.mails.push(mail);
  }
}

export interface AuthnLocalOptions {
  /** Over the `authn.local` configuration of the app. */
  readonly local?: Record<string, unknown>;
  /** Runs last, so it replaces a registration made here. */
  readonly register?: (container: IContainer) => unknown;
}

/**
 * authn-local in an app of its own, over the users stores, listeners and hooks; only the mailer, sessions, throttle and
 * secrets are fakes. The stores are built here, so they use the Orm the suite booted in root. End it with `disposeTestApps()`.
 */
export async function startAuthnLocal({ local, register }: AuthnLocalOptions = {}) {
  const identities = new UserIdentityStore();
  const passwords = new UserPasswordStore();
  const ages = new UserPasswordAgeSource();
  const mailer = new RecordingMailer();
  const sessions = new MemorySessionIssuer();
  const secrets = new MemorySecretStore();
  const events = new RecordingEventListener();

  const app = await createTestApp({
    scope: 'child',
    bootstrap: false,
    config: { authn: { local: { reset: { url: 'https://app.test/reset', revokeTokens: false }, mail: { delivery: 'InlineAuthnMailDispatcher' }, ...local } } },
    register: (c) => {
      c.register(() => identities).as(IdentityStore);
      c.register(() => passwords).as(PasswordCredentialStore);
      c.register(() => ages).as(PasswordAgeSource);
      c.register(() => new UserAddressVerifier()).as(IdentityAddressVerifier);
      c.register(() => new UserAddressChange()).as(IdentityAddressChange);
      c.register(() => mailer).as(PasswordMailer);
      c.register(() => sessions).as(SessionIssuer);
      c.register(() => new FakeBackoffThrottle(DEFAULT_THROTTLE)).as(AuthnThrottle);
      c.register(() => secrets).as(SecretStore);
      c.register(() => events).as(AuthnEventListener);
      c.register(() => DI.resolve(Hooks)).as(Hooks);
      // The suites register their own doubles in root.
      c.register(LocalPasswordService).as(PasswordService);
      c.register(LocalPasswordResetService).as(PasswordResetService);
      c.register(LocalAddressVerificationService).as(AddressVerificationService);
      return register?.(c);
    },
  });

  return {
    app,
    identities,
    passwords,
    mailer,
    sessions,
    secrets,
    events,
    hasher: await app.resolve<PasswordHasher>(PasswordHasher),
    service: (await app.resolve<PasswordService>(PasswordService)) as LocalPasswordService,
    resets: (await app.resolve<PasswordResetService>(PasswordResetService)) as LocalPasswordResetService,
    verification: await app.resolve<AddressVerificationService>(AddressVerificationService),
    mails: await app.resolve(AuthnMailRequests),
    strategy: await app.resolve(LocalPasswordStrategy),
  };
}
