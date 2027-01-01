import { expect } from 'chai';
import { setTimeout as delay } from 'node:timers/promises';
import { AsyncService, Autoinject, DI, NewInstance, Singleton } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Session, SessionIssuer, sessionKey } from '@spinajs/authn/contracts';
import type { AuthnFacts, IdentityRef, SessionInit } from '@spinajs/authn/contracts';
import { DefaultSessionIssuer } from '../src/index.js';
import { uncacheOwned, withSessionConfig } from './support.js';

const alice: IdentityRef = { type: 'user', id: 'alice' };
const facts = (): AuthnFacts => ({ method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date() });
const SESSION_CONFIG = { authn: { session: { service: 'MemorySessionStore', expiration: { service: 'SlidingCappedExpiration', ttl: 30, maxLifetime: 480 }, pendingTtlSeconds: 300 } } };

const failureOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => undefined,
    (err: unknown) => err,
  );

describe('the session class the issuer builds', () => {
  let child: IContainer;

  beforeEach(async () => {
    await withSessionConfig(SESSION_CONFIG, [DefaultSessionIssuer, SessionIssuer]);
    child = DI.RootContainer.child();
  });

  afterEach(async () => {
    await child.dispose();
    uncacheOwned([DefaultSessionIssuer, SessionIssuer]);
  });

  const signedIn = async (sessionClass?: new (init: SessionInit) => object) => {
    if (sessionClass) child.register(sessionClass).as(Session);
    const issuer = await child.resolve(DefaultSessionIssuer);
    const { id } = await issuer.issue(alice, facts());
    return { issuer, id };
  };

  it('builds a plain Session when nothing is registered, a new one per restore', async () => {
    const { issuer, id } = await signedIn();
    const first = await issuer.restore(id);
    const second = await issuer.restore(id);
    expect([first?.constructor, second?.constructor]).to.deep.eq([Session, Session]);
    expect(first).to.not.eq(second);
  });

  it('builds the class registered as Session in the container of the issuer', async () => {
    @NewInstance()
    class AppSession extends Session {
      public get theme(): string | undefined {
        return this.get(sessionKey('Theme', (raw) => (typeof raw === 'string' ? raw : undefined)));
      }
    }
    const { issuer, id } = await signedIn(AppSession);
    await issuer.set({ id, state: 'active' }, 'Theme', 'dark');
    const session = await issuer.restore(id);
    expect(session).to.be.instanceOf(AppSession);
    expect((session as AppSession).theme).to.eq('dark');

    const rootIssuer = await DI.resolve(DefaultSessionIssuer);
    expect((await rootIssuer.restore(id))?.constructor).to.eq(Session);
  });

  it('accepts a class that copies the handle before calling super', async () => {
    @NewInstance()
    class CopyingSession extends Session {
      constructor(init: SessionInit) {
        super({ ...init, handle: { ...init.handle } });
      }
    }
    const { issuer, id } = await signedIn(CopyingSession);
    for (const restored of [await issuer.restore(id), await issuer.restore(id)]) {
      expect(restored).to.be.instanceOf(CopyingSession);
      expect(restored?.handle.id).to.eq(id);
    }
  });

  it('refuses a registered class that hands back one shared instance, also for the same session', async () => {
    @Singleton()
    class SharedSession extends Session {}
    const { issuer, id } = await signedIn(SharedSession);
    const other = await issuer.issue({ type: 'user', id: 'bob' }, facts());
    expect(await issuer.restore(id)).to.be.instanceOf(SharedSession);
    for (const next of [other.id, id]) {
      expect(await failureOf(issuer.restore(next))).to.be.instanceOf(Error).with.property('message').that.matches(/@NewInstance\(\) on SharedSession/);
    }
  });

  it('refuses a shared instance that another issuer of the process handed out', async () => {
    @Singleton()
    class SharedSession extends Session {}
    DI.register(SharedSession).as(Session);
    try {
      const rootIssuer = await DI.resolve(DefaultSessionIssuer);
      const childIssuer = await child.resolve(DefaultSessionIssuer);
      expect(childIssuer).to.not.eq(rootIssuer);
      const first = await rootIssuer.issue(alice, facts());
      const second = await childIssuer.issue({ type: 'user', id: 'bob' }, facts());
      expect(await rootIssuer.restore(first.id)).to.be.instanceOf(SharedSession);
      expect(await failureOf(childIssuer.restore(second.id))).to.be.instanceOf(Error).with.property('message').that.matches(/@NewInstance\(\) on SharedSession/);
    } finally {
      DI.unregister(SharedSession);
      DI.uncache(SharedSession);
    }
  });

  it('refuses a registration that is no Session, naming what it resolved to', async () => {
    class NotASession {}
    const { issuer, id } = await signedIn(NotASession);
    expect(await failureOf(issuer.restore(id))).to.be.instanceOf(Error).with.property('message').that.matches(/resolved to NotASession, which is not a Session/);
  });

  it('refuses a class with an AsyncService dependency and leaves no unhandled rejection', async () => {
    class Slow extends AsyncService {
      public async resolve(): Promise<void> {
        await delay(5);
        throw new Error('slow dependency failed');
      }
    }
    @NewInstance()
    class NeedsSlow extends Session {
      @Autoinject(Slow)
      public slow!: Slow;
    }
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    try {
      const { issuer, id } = await signedIn(NeedsSlow);
      expect(await failureOf(issuer.restore(id))).to.be.instanceOf(Error).with.property('message').that.matches(/not a Session/);
      await delay(30);
      expect(unhandled).to.deep.eq([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
