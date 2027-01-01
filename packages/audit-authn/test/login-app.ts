import { AuthenticationStrategy, AuthnAudit, AuthnService, IdentityStore, PasswordCredentialStore, PrincipalFactory, SessionIssuer } from '@spinajs/authn';
import { FakeIdentityStore, FakeStrategy, MemoryPasswordCredentialStore, MemorySessionIssuer, RecordingPrincipalFactory } from '@spinajs/authn-testing';
import type { IContainer } from '@spinajs/di';
import '@spinajs/log';
import type { ILogEntry, MemoryTarget } from '@spinajs/log';
import { createTestApp } from '@spinajs/testing';

// No Bootstrapper runs here, and the @spinajs/authn root registers its schema only in one.
import '@spinajs/authn/register-schema';
import '../src/index.js';

export interface LoginApp {
  readonly service: AuthnService;
  readonly identities: FakeIdentityStore;
  readonly passwords: MemoryPasswordCredentialStore;
  readonly sessions: MemorySessionIssuer;
  /** What the loggers of the app wrote, oldest first. */
  logs(): readonly ILogEntry[];
  /** Settles when the recorder wrote what it buffered. */
  settled(): Promise<void>;
  dispose(): Promise<void>;
}

/** The real authentication service and recorder over fake stores, with a password login; `audit` is the application's `audit` section. */
export async function createLoginApp(audit: Record<string, unknown>): Promise<LoginApp> {
  const identities = new FakeIdentityStore();
  const passwords = new MemoryPasswordCredentialStore();
  const sessions = new MemorySessionIssuer();
  // The strategy is found by the name of this function.
  const KitPasswordStrategy = (): FakeStrategy => FakeStrategy.password({ identities, passwords });

  const app = await createTestApp({
    bootstrap: false,
    config: {
      authn: { strategies: [{ name: 'local', service: KitPasswordStrategy.name }] },
      audit,
      logger: { targets: [{ name: 'Memory', type: 'MemoryTarget' }], rules: [{ name: '*', level: 'trace', target: 'Memory' }] },
    },
    register: (c: IContainer) => {
      c.register(() => identities).as(IdentityStore);
      c.register(() => passwords).as(PasswordCredentialStore);
      c.register(() => sessions).as(SessionIssuer);
      c.register(RecordingPrincipalFactory).as(PrincipalFactory);
      c.register(KitPasswordStrategy).as(AuthenticationStrategy);
    },
    resolve: [AuthnService],
  });
  const target = await app.resolve<MemoryTarget>('MemoryTarget');
  const events = await app.resolve(AuthnAudit);
  return { service: await app.resolve(AuthnService), identities, passwords, sessions, logs: () => target.getRecords(), settled: () => events.settled(), dispose: () => app.dispose() };
}
