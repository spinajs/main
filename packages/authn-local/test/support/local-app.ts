import { mock } from 'node:test';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { ActionHook } from '@spinajs/hooks';
import { Log } from '@spinajs/log-common';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';
import { AddressVerificationService, AuthnEventListener, AuthnThrottle, EmailCodeService, IdentityAddressChange, IdentityAddressVerifier, IdentityStore, MfaEnrolmentMarks, PasswordCredentialStore, PasswordResetService, PasswordService, SecretStore, SessionIssuer, TokenService } from '@spinajs/authn/contracts';
import { configurationViolations, createTestApp } from '@spinajs/testing';

import '../../src/address-verification.js';
import '../../src/email-code/service.js';
import { PasswordAgeSource } from '../../src/expiration.js';
import { PasswordHasher } from '../../src/hasher.js';
import type { Argon2PasswordHasher } from '../../src/hasher.js';
import { PasswordMailer } from '../../src/mailer.js';
import { AuthnMailDispatcher } from '../../src/mail/contracts.js';
import { AuthnMailDelivery } from '../../src/mail/delivery.js';
import { AuthnMailRequests } from '../../src/mail/requests.js';
import type { LocalPasswordResetService } from '../../src/password-reset.js';
import '../../src/password-reset.js';
import { AUTHN_LOCAL_CONFIGURATION_SCHEMA } from '../../src/schema.js';
import type { LocalPasswordService } from '../../src/service.js';
import '../../src/service.js';
import { logLine } from './recording-log.js';

const CONTRACTS = {
  identities: IdentityStore,
  passwords: PasswordCredentialStore,
  sessions: SessionIssuer,
  throttle: AuthnThrottle,
  tokens: TokenService,
  secrets: SecretStore,
  mailer: PasswordMailer,
  dispatcher: AuthnMailDispatcher,
  events: AuthnEventListener,
  verifier: IdentityAddressVerifier,
  addressChange: IdentityAddressChange,
  hook: ActionHook,
  marks: MfaEnrolmentMarks,
  ages: PasswordAgeSource,
} as const;

/** What the app registers under each contract; null or missing: nothing. */
type Fakes = { readonly [K in keyof typeof CONTRACTS]?: (typeof CONTRACTS)[K]['prototype'] | null };

export const SCHEMAS = [AUTHN_CONFIGURATION_SCHEMA, AUTHN_LOCAL_CONFIGURATION_SCHEMA];

/** The keys the schema refuses in this `authn.local`. */
export const violations = (local: Record<string, unknown>) => configurationViolations({ schemas: SCHEMAS, config: { authn: { local } } });

export interface LocalAppOptions extends Fakes {
  /** The `authn.local` configuration. */
  readonly local?: Record<string, unknown>;
  /** For a class the container has to build, such as a hasher. */
  readonly register?: (container: IContainer) => unknown;
}

/** An app of its own with this `authn.local`. `warnings` gets what the classes of the package log; end it with `disposeTestApps()`. */
export async function localApp(local: Record<string, unknown> = {}, register?: (container: IContainer) => unknown) {
  const app = await createTestApp({
    scope: 'child',
    bootstrap: false,
    schemas: SCHEMAS,
    config: { authn: { local } },
    register,
  });
  const warnings: string[] = [];
  mock.method(DI.resolve(Log, ['authn-local']), 'warn', (...args: unknown[]) => void warnings.push(logLine(...args)));
  return { app, warnings };
}

/** `localApp` over the fakes, with the hasher and the password service resolved. */
export async function startLocal({ local, register, ...fakes }: LocalAppOptions) {
  const { app, warnings } = await localApp(local, (c) => {
    for (const key of Object.keys(CONTRACTS) as (keyof Fakes)[]) {
      const fake = fakes[key];
      if (fake) c.register(() => fake).as(CONTRACTS[key]);
    }
    return register?.(c);
  });
  return {
    app,
    warnings,
    hasher: (await app.resolve<PasswordHasher>(PasswordHasher)) as Argon2PasswordHasher,
    service: (await app.resolve<PasswordService>(PasswordService)) as LocalPasswordService,
    resets: (await app.resolve<PasswordResetService>(PasswordResetService)) as LocalPasswordResetService,
    verification: await app.resolve(AddressVerificationService),
    emailCodes: await app.resolve(EmailCodeService),
    delivery: await app.resolve(AuthnMailDelivery),
    mails: await app.resolve(AuthnMailRequests),
  };
}
