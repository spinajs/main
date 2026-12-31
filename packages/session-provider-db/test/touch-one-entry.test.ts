import 'mocha';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import sinon from 'sinon';
import { UserSession } from '@spinajs/authn-session';
import type { ISession } from '@spinajs/authn-session';
import type { DbSessionStore } from '../src/index.js';
import { DbSession } from '../src/models/DbSession.js';
import { bootStore, disposeStore, interleave } from './support.js';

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

  it('a view of another impersonator is refused after one read', async () => {
    const view = await viewed({ Impersonator: { type: 'user', id: 'admin' } });
    const before = await DbSession.all();
    const state = await interleave();

    expect(await store.touch(new UserSession({ ...view, Impersonator: { type: 'user', id: 'root' } }), 'theme')).to.equal(false);

    expect(state.reads).to.equal(1);
    expect(await DbSession.all()).to.deep.equal(before);
  });
});
