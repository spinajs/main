import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DateTime } from 'luxon';
import sinon from 'sinon';
import { DI } from '@spinajs/di';
import { LogLevel } from '@spinajs/log';
import { QueryContext } from '@spinajs/orm';
import type { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { DefaultSessionIssuer, UserSession, encodeSessionData, storageKeyOf } from '@spinajs/authn-session';
import type { ISession } from '@spinajs/authn-session';
import type { DbSessionStore } from '../src/index.js';
import { DbSession } from '../src/models/DbSession.js';
import { bootStore, disposeStore, logged, sessionConnection } from './support.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const alice = { type: 'user', id: 'alice' };
const admin = { type: 'user', id: 'admin' };
const TEN_LOST = /came first 10 times in a row/;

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

  const { Select, Update } = QueryContext;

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

  const ENDINGS: [string, () => Promise<unknown>][] = [
    ['deleted', () => store.delete('k')],
    ['revoked with its subject', () => store.deleteBySubject(alice)],
    ['moved to another State', () => write({ State: 'pending' })],
  ];
  for (const [name, end] of ENDINGS) {
    it(`a session ${name} between two rounds is not written`, async () => {
      const view = await viewed();
      let after: unknown;
      const state = await interleave(
        [Select, () => storeData({ theme: 'light', cart: 7 })],
        [
          Update,
          async () => {
            await end();
            after = await DbSession.all();
          },
        ],
      );

      expect(await store.touch(view, 'theme')).to.equal(false);

      expect(state.left).to.deep.equal([]);
      expect(await DbSession.all()).to.deep.equal(after);
    });
  }

  it('ten lost rounds are an error, not a success', async () => {
    const view = await viewed();
    const changes = Array.from({ length: 10 }, (_value, i): Step => [Select, () => storeData({ theme: 'light', cart: i })]);
    const state = await interleave(...changes);

    await expect(store.touch(view, 'theme')).to.be.rejectedWith(TEN_LOST);

    expect(state.reads).to.equal(10);
    expect(await stored()).to.deep.equal({ theme: 'light', cart: 9 });
  });

  it('Data that no longer decodes is not overwritten: touch answers false and logs the subject', async () => {
    const view = await viewed();
    await write({ Data: '{not json' });

    for (const only of ['theme', undefined]) {
      const [renewed, entries] = await logged(() => store.touch(view, only));
      expect(renewed).to.equal(false);
      expect(entries.map((e) => e.level)).to.deep.equal([LogLevel.Warn]);
      expect(entries[0].text).to.contain('user:alice').and.to.not.contain('not json');
    }

    expect((await DbSession.all()).map((r) => r.Data)).to.deep.equal(['{not json']);
  });

  const REFUSED: [string, Partial<ISession>, Partial<DbSession>, Partial<ISession>][] = [
    ['without a State', { State: 'pending' }, { State: null }, {}],
    ['with an unknown State', { State: 'pending' }, { State: 'archived' }, {}],
    ['pending without an Expiration', { State: 'pending' }, { Expiration: null }, {}],
    ['of another impersonator', { Impersonator: admin }, {}, { Impersonator: { type: 'user', id: 'root' } }],
    ['with an impersonator, for a view without one', { Impersonator: admin }, {}, { Impersonator: undefined }],
    ['without an impersonator, for a view with one', {}, {}, { Impersonator: admin }],
  ];
  for (const [name, saved, changed, viewedAs] of REFUSED) {
    it(`a session ${name} is refused after one read`, async () => {
      const view = await viewed(saved);
      if (Object.keys(changed).length > 0) {
        await write(changed);
      }
      const before = await DbSession.all();
      const state = await interleave();

      expect(await store.touch(new UserSession({ ...view, ...viewedAs }), 'theme')).to.equal(false);

      expect(state.reads).to.equal(1);
      expect(await DbSession.all()).to.deep.equal(before);
    });
  }

  describe('through the session issuer', () => {
    let issuer: DefaultSessionIssuer;

    beforeEach(async () => {
      issuer = await DI.resolve(DefaultSessionIssuer);
    });

    const issue = () => issuer.issue(alice, { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date() });

    it('set fails when the session is deleted between two rounds', async () => {
      const handle = await issue();
      await interleave([Select, () => Promise.resolve()], [Select, () => storeData({ cart: 7 })], [Update, () => store.deleteBySubject(alice)]);

      await expect(issuer.set(handle, 'theme', 'dark')).to.be.rejectedWith('Unknown or expired session');

      expect(await DbSession.all()).to.deep.equal([]);
    });

    it('set fails when another write comes first ten times', async () => {
      const handle = await issue();
      await interleave([Select, () => Promise.resolve()], ...Array.from({ length: 10 }, (_value, i): Step => [Select, () => storeData({ cart: i })]));

      await expect(issuer.set(handle, 'theme', 'dark')).to.be.rejectedWith(TEN_LOST);
    });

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
