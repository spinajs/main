import 'mocha';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import { DI } from '@spinajs/di';
import { runSessionIssuerConformance } from '@spinajs/authn-testing';
import { DefaultSessionIssuer, UserSession } from '@spinajs/authn-session';
import { createTestDatabase } from '@spinajs/testing-orm';
import type { TestDatabase } from '@spinajs/testing-orm';
import { runSessionProviderConformance, runSingleEntryTouchConformance } from '../../authn-session/test/conformance/session-provider-conformance.js';
import type { IConformanceExpiration, SessionProviderFactory } from '../../authn-session/test/conformance/session-provider-conformance.js';
import { sessionKitHarness } from '../../authn-session/test/kit-harness.js';
import type { DbSessionStore } from '../src/index.js';
import { DbSession } from '../src/models/DbSession.js';
import { bootStore, disposeStore, storedKeys } from './support.js';

describe('db session provider on PGlite', function () {
  this.timeout(60000);

  let db: TestDatabase;

  before(async () => {
    db = await createTestDatabase({ connection: 'session-provider-connection' });
    // Starts PGlite here: the shared suites set a timeout of their own on their cases.
    await boot({});
  });

  after(async () => {
    await disposeStore();
    await db.dispose();
  });

  const boot = async (session: Record<string, unknown>) => {
    const store = await bootStore(session, db.config);
    await store.truncate();
    return store;
  };

  const save = (store: DbSessionStore, SessionId: string, extra: Partial<UserSession> = {}) => store.save(new UserSession({ SessionId, Subject: { type: 'user', id: 'alice' }, State: 'active', Expiration: DateTime.now().plus({ minutes: 5 }), Data: new Map([['Ip', '203.0.113.7']]), ...extra }));

  it('the sweep removes the passed sessions and the pending ones without an expiration', async () => {
    const store = await boot({});
    await save(store, 'live');
    await save(store, 'never-ends');
    await save(store, 'pending', { State: 'pending' });
    await save(store, 'passed', { Expiration: DateTime.now().minus({ minutes: 1 }) });
    await DbSession.update({ Expiration: null }).whereIn('SessionId', ['never-ends', 'pending']);

    expect(await store.cleanupExpired()).to.equal(2);
    expect((await storedKeys()).sort()).to.deep.equal(['live', 'never-ends']);
  });

  // The suite types the provider against authn-session's sources, the store against its build.
  const conformanceFactory = ((expiration: IConformanceExpiration) => boot({ expiration })) as unknown as SessionProviderFactory;
  runSessionProviderConformance(conformanceFactory);
  runSingleEntryTouchConformance(conformanceFactory);

  runSessionIssuerConformance(
    sessionKitHarness('DbSessionStore', async (session) => {
      await boot(session);
      return { issuer: await DI.resolve(DefaultSessionIssuer), storage: { storedKeys }, dispose: disposeStore };
    }),
    { title: 'session issuer conformance (DbSessionStore, PGlite)' },
  );
});
