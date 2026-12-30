import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DateTime } from 'luxon';
import sinon from 'sinon';
import { LogLevel } from '@spinajs/log';
import { UserSession } from '@spinajs/authn-session';
import type { ISession } from '@spinajs/authn-session';
import { QueryContext } from '@spinajs/orm';
import type { DbSessionStore } from '../src/index.js';
import { DbSession } from '../src/models/DbSession.js';
import { bootStore, disposeStore, interleave, logged } from './support.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const alice = { type: 'user', id: 'alice' };
const admin = { type: 'user', id: 'admin' };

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

  it('SR-session revocation: a session given another impersonator between the read and the write is not written', async () => {
    for (const only of ['theme', undefined]) {
      const view = await viewed({ Impersonator: admin });
      const state = await interleave([QueryContext.Select, () => write({ ImpersonatorId: 'user:root' })]);

      expect(await store.touch(view, only), `touch ${only}`).to.equal(false);

      expect([state.reads, state.left]).to.deep.equal([2, []]);
      expect((await store.restore('k'))!.Data.get('theme')).to.equal('light');
      sinon.restore();
    }
  });
});
