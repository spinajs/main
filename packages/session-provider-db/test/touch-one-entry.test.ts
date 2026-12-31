import 'mocha';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import sinon from 'sinon';
import { DI } from '@spinajs/di';
import { QueryContext } from '@spinajs/orm';
import type { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { DefaultSessionIssuer, UserSession, encodeSessionData, storageKeyOf } from '@spinajs/authn-session';
import type { ISession } from '@spinajs/authn-session';
import type { DbSessionStore } from '../src/index.js';
import { DbSession } from '../src/models/DbSession.js';
import { bootStore, disposeStore, sessionConnection } from './support.js';

const alice = { type: 'user', id: 'alice' };

describe('db session provider touch of one entry', function () {
  this.timeout(30000);

  let store: DbSessionStore;

  before(async () => {
    store = await bootStore();
  });

  beforeEach(() => store.truncate());

  afterEach(() => sinon.restore());

  after(async () => {
    await disposeStore();
  });

  /** A stored session and the view a request read of it, with a new value of `theme`. */
  async function viewed(extra: Partial<ISession> = {}): Promise<ISession> {
    const session = new UserSession({ SessionId: 'k', Subject: alice, State: 'active', Expiration: DateTime.now().plus({ minutes: 5 }), Data: new Map([['theme', 'light']]), ...extra });
    await store.save(session);
    return new UserSession({ ...session, Data: new Map([['theme', 'dark']]) });
  }

  const write = async (values: Partial<DbSession>): Promise<void> => {
    await DbSession.update(values).where('Subject', 'user:alice');
  };
  const storeData = (data: Record<string, unknown>) => write({ Data: encodeSessionData(new Map(Object.entries(data))) });
  const stored = async (id = 'k') => Object.fromEntries((await store.restore(id))!.Data);

  type Step = [after: QueryContext, change: () => Promise<unknown>];

  /** Runs each change once, in order, right after the next statement of its kind; `reads` counts the selects of the code under test. */
  async function interleave(...steps: Step[]): Promise<{ reads: number; left: Step[] }> {
    const db = (await sessionConnection()) as SqliteOrmDriver;
    const execute = db.executeOnDb.bind(db);
    const state = { reads: 0, left: steps };
    let changing = false;
    sinon.stub(db, 'executeOnDb').callsFake(async (stmt, params, context) => {
      const result: unknown = await execute(stmt, params, context);
      if (changing) {
        return result;
      }
      state.reads += context === QueryContext.Select ? 1 : 0;
      if (state.left[0]?.[0] === context) {
        changing = true;
        await state.left.shift()![1]();
        changing = false;
      }
      return result;
    });
    return state;
  }

  const { Select } = QueryContext;

  it('a value another request stores between the read and the UPDATE stays, and the renewal is repeated', async () => {
    const view = await viewed();
    const state = await interleave([Select, () => storeData({ theme: 'light', cart: 7 })]);

    expect(await store.touch(view, 'theme')).to.equal(true);

    expect(state.reads).to.equal(2);
    expect(await stored()).to.deep.equal({ theme: 'dark', cart: 7 });
    expect(view.Expiration!.toMillis()).to.be.greaterThan(DateTime.now().plus({ minutes: 50 }).toMillis());
  });

  it('a later write of the same entry stays, also when it changes the case only', async () => {
    const view = await viewed();
    const state = await interleave([Select, () => storeData({ theme: 'Light' })]);

    expect(await store.touch(view, 'theme')).to.equal(false);

    expect(state.reads).to.equal(2);
    expect(await stored()).to.deep.equal({ theme: 'Light' });
  });

  it('a view of another impersonator is refused after one read', async () => {
    const view = await viewed({ Impersonator: { type: 'user', id: 'admin' } });
    const before = await DbSession.all();
    const state = await interleave();

    expect(await store.touch(new UserSession({ ...view, Impersonator: { type: 'user', id: 'root' } }), 'theme')).to.equal(false);

    expect(state.reads).to.equal(1);
    expect(await DbSession.all()).to.deep.equal(before);
  });

  describe('through the session issuer', () => {
    let issuer: DefaultSessionIssuer;

    beforeEach(async () => {
      issuer = await DI.resolve(DefaultSessionIssuer);
    });

    const issue = () => issuer.issue(alice, { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date() });

    it('parallel renewals of one session neither fail nor remove a value stored meanwhile', async () => {
      const handle = await issue();
      const row = (await store.restore(storageKeyOf(handle.id)))!;
      row.Data.set('authn:lastSeenAt', Date.now() - 600_000);
      await store.save(new UserSession({ ...row, Expiration: DateTime.now().plus({ minutes: 5 }) }));

      const [, ...restored] = await Promise.all([issuer.set(handle, 'theme', 'dark'), ...Array.from({ length: 30 }, () => issuer.restore(handle.id))]);

      expect(restored.every((session) => session !== null)).to.equal(true);
      expect(await stored(storageKeyOf(handle.id))).to.include({ theme: 'dark' });
    });
  });
});
