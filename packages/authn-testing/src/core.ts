import { DefaultAuthnService, MemoryAuthnThrottle } from '@spinajs/authn';
import { AuthenticationStrategy, AuthnEventListener, AuthnService, AuthnThrottle, IdentityLinkStore, IdentityStore, MfaStep, PrincipalFactory, SessionIssuer } from '@spinajs/authn/contracts';
import { DefaultSessionIssuer, MemorySessionStore, SessionProvider } from '@spinajs/authn-session';
import type { Class, IContainer } from '@spinajs/di';
import { createTestApp } from '@spinajs/testing';
import { asPlainObject } from '@spinajs/util';
import { RecordingEventListener } from './fakes/events.js';
import { MemoryLinkStore } from './fakes/links.js';
import { RecordingPrincipalFactory } from './fakes/principals.js';
import type { Harness, SessionStoragePort } from './harness/ports.js';

/** An entry of `authn.strategies` or `authn.mfa.steps`, for a class that is registered in DI. */
export interface ListedService {
  readonly name: string;
  readonly service: string;
}

export interface TestAuthnOptions {
  /** `authn.strategies`, in this order. */
  readonly strategies: readonly (AuthenticationStrategy | ListedService)[];
  /** `authn.mfa.steps`, in this order; none by default. */
  readonly steps?: readonly (MfaStep | ListedService)[];
  readonly identities: IdentityStore;
  /** An empty MemoryLinkStore by default. */
  readonly links?: IdentityLinkStore;
  /** The configuration without the two lists above; the schemas fill in their defaults. Without `logger`, the loggers write nowhere. */
  readonly config?: { readonly authn?: Readonly<Record<string, unknown>>; readonly [section: string]: unknown };
  /** Registrations of the test, made after those of the kit: a later one replaces the kit's, a listener or a hook is added. */
  readonly register?: (container: IContainer) => void;
}

/** A booted login service, with the harness ports that look at it. */
export interface TestAuthn extends Required<Pick<Harness, 'service' | 'sessions' | 'sessionStorage' | 'throttle' | 'principals' | 'dispose'>> {
  readonly container: IContainer;
  readonly events: RecordingEventListener;
}

class TestSessionStore extends MemorySessionStore implements SessionStoragePort {
  public async storedKeys(): Promise<readonly string[]> {
    return [...this.Sessions.keys()];
  }
}

const isListed = (s: AuthenticationStrategy | MfaStep | ListedService): s is ListedService => 'service' in s;

/** The configuration entries of `services`; a ready instance is listed under its own name. */
const entriesOf = (services: readonly (AuthenticationStrategy | MfaStep | ListedService)[]): ListedService[] =>
  services.map((s) => ({ name: s.name, service: isListed(s) ? s.service : s.name }));

function registerInstances(container: IContainer, base: Class<unknown>, services: readonly (AuthenticationStrategy | MfaStep | ListedService)[]): void {
  for (const s of services) {
    if (isListed(s)) continue;
    // The configuration finds a factory by its name.
    const factory = { [s.name]: () => s }[s.name];
    container.register(factory).as(base);
  }
}

/**
 * Boots the login service an application runs, in a child container: the real service, MFA policy, hooks runner, session
 * issuer and throttle, the last two in memory. The test brings the identities, the strategies and the MFA steps.
 */
export async function createTestAuthn(options: TestAuthnOptions): Promise<TestAuthn> {
  const { strategies, steps = [], identities, links = new MemoryLinkStore(), config = {} } = options;
  const events = new RecordingEventListener();
  const principals = new RecordingPrincipalFactory();

  const app = await createTestApp({
    scope: 'child',
    // The process may hold bootstrappers of packages that are not under test.
    bootstrap: false,
    config: {
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
      ...config,
      authn: {
        ...config.authn,
        strategies: entriesOf(strategies),
        mfa: { ...asPlainObject(config.authn?.mfa), steps: entriesOf(steps) },
        session: { ...asPlainObject(config.authn?.session), service: TestSessionStore.name },
        throttle: { ...asPlainObject(config.authn?.throttle), service: MemoryAuthnThrottle.name },
      },
    },
    register: (container) => {
      container.register(() => identities).as(IdentityStore);
      container.register(() => links).as(IdentityLinkStore);
      container.register(() => principals).as(PrincipalFactory);
      container.register(() => events).as(AuthnEventListener);
      container.register(TestSessionStore).as(SessionProvider);
      // Registered here too, or what another test left in the root container would come first.
      container.register(DefaultAuthnService).as(AuthnService);
      container.register(DefaultSessionIssuer).as(SessionIssuer);
      container.register(MemoryAuthnThrottle).as(AuthnThrottle);
      registerInstances(container, AuthenticationStrategy, strategies);
      registerInstances(container, MfaStep, steps);
      options.register?.(container);
    },
  });

  try {
    const service = await app.resolve<AuthnService>(AuthnService);
    const throttle = await app.resolve<MemoryAuthnThrottle>(MemoryAuthnThrottle);
    return {
      container: app.container,
      service,
      sessions: await app.resolve<SessionIssuer>(SessionIssuer),
      sessionStorage: await app.resolve<TestSessionStore>(TestSessionStore),
      throttle: { throttle, params: throttle.params },
      events,
      principals: { calls: () => principals.calls },
      dispose: () => app.dispose(),
    };
  } catch (e) {
    await app.dispose();
    throw e;
  }
}
