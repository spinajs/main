import { AuthenticationStrategy, IdentityAddressVerifier, MfaEnrolmentMarks, MfaStep, PasswordCredentialStore, PasswordService, SecretStore } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { FakeIdentityStore, MemoryMfaEnrolmentMarks, MemoryPasswordCredentialStore, MemorySecretStore } from '@spinajs/authn-testing';
import type { SeedPort } from '@spinajs/authn-testing';
import { createTestAuthn } from '@spinajs/authn-testing/core';

import '../../src/register-schema.js';
import { EMAIL_CODE_STEP, EmailCodeMfaStep } from '../../src/email-code/step.js';
import { EmailCodeStrategy } from '../../src/email-code/strategy.js';
import { Argon2PasswordHasher, PasswordHasher } from '../../src/hasher.js';
import { PasswordMailer } from '../../src/mailer.js';
import { LocalPasswordPolicy } from '../../src/policy.js';
import { LocalPasswordService } from '../../src/service.js';
import { LocalPasswordStrategy } from '../../src/strategy.js';
import { RecordingMailer } from '../mail/support.js';

class Verifier extends IdentityAddressVerifier {
  constructor(private readonly identities: FakeIdentityStore) {
    super();
  }
  public async markVerified(id: IdentityRef): Promise<void> {
    this.identities.setStatus(id, { addressVerified: true });
  }
}

/** The login service of an application over the classes of this package, all built by the container, with `authn` as its configuration. */
export async function startLogin(authn: Readonly<Record<string, unknown>> = {}) {
  const identities = new FakeIdentityStore();
  const passwords = new MemoryPasswordCredentialStore();
  const marks = new MemoryMfaEnrolmentMarks();
  const mailer = new RecordingMailer();
  const app = await createTestAuthn({
    identities,
    strategies: [
      { name: 'local', service: LocalPasswordStrategy.name },
      { name: EMAIL_CODE_STEP, service: EmailCodeStrategy.name },
    ],
    steps: [{ name: EMAIL_CODE_STEP, service: EmailCodeMfaStep.name }],
    config: { authn },
    register: (c) => {
      c.register(LocalPasswordStrategy).as(AuthenticationStrategy);
      c.register(EmailCodeStrategy).as(AuthenticationStrategy);
      c.register(EmailCodeMfaStep).as(MfaStep);
      c.register(LocalPasswordService).as(PasswordService);
      c.register(LocalPasswordPolicy).asSelf();
      c.register(Argon2PasswordHasher).as(PasswordHasher);
      c.register(MemorySecretStore).as(SecretStore);
      c.register(() => passwords).as(PasswordCredentialStore);
      c.register(() => marks).as(MfaEnrolmentMarks);
      c.register(() => mailer).as(PasswordMailer);
      c.register(() => new Verifier(identities)).as(IdentityAddressVerifier);
    },
  });
  const hasher = await app.container.resolve<PasswordHasher>(PasswordHasher);
  const seed: SeedPort = {
    async user(spec) {
      const id = identities.add({ login: spec.login, email: spec.email ?? spec.login, status: spec.status });
      if (spec.password !== undefined) await passwords.set(id, await hasher.hash(spec.password));
      return id;
    },
    setStatus: async (id, status) => identities.setStatus(id, status),
  };
  return {
    ...app,
    seed,
    identities,
    marks,
    mailer,
    password: (await app.container.resolve<PasswordService>(PasswordService)) as LocalPasswordService,
    step: await app.container.resolve<EmailCodeMfaStep>(EmailCodeMfaStep),
  };
}
