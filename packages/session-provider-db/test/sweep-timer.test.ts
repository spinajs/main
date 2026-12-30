import 'mocha';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import sinon from 'sinon';
import { LogLevel } from '@spinajs/log';
import { UserSession } from '@spinajs/authn-session';
import { DbSessionStore } from '../src/index.js';
import { bootStore, disposeStore, logged, storedKeys } from './support.js';

const INTERVAL = 5000;

describe('db session provider sweep timer', function () {
  this.timeout(30000);

  let clock: sinon.SinonFakeTimers;
  let sweep: sinon.SinonSpy<[], Promise<number>>;

  beforeEach(() => {
    clock = sinon.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    sweep = sinon.spy(DbSessionStore.prototype, 'cleanupExpired');
  });

  afterEach(async () => {
    sinon.restore();
    await disposeStore();
  });

  const saveExpired = (store: DbSessionStore) => store.save(new UserSession({ SessionId: 'expired', Subject: { type: 'user', id: 'alice' }, State: 'active', Expiration: DateTime.now().minus({ hours: 1 }), Data: new Map() }));

  it('removes an expired session on the first tick and logs how many it removed', async () => {
    await saveExpired(await bootStore({ db: { cleanupInterval: INTERVAL } }));

    const [, entries] = await logged(async () => {
      clock.tick(INTERVAL);
      expect(await sweep.firstCall.returnValue).to.equal(1);
      await new Promise((resolve) => setImmediate(resolve));
    });

    expect(await storedKeys()).to.deep.equal([]);
    expect(entries.map((e) => e.level)).to.deep.equal([LogLevel.Info]);
    expect(entries[0].text).to.contain('Cleaned up expired session, count: 1');
  });

  it('does not keep the process alive', async () => {
    const store = await bootStore({ db: { cleanupInterval: INTERVAL } });

    expect((Reflect.get(store, 'CleanupTimer') as NodeJS.Timeout).hasRef()).to.equal(false);
  });

  it('starts no timer when cleanupInterval is 0', async () => {
    const store = await bootStore({ db: { cleanupInterval: 0 } });

    expect(Reflect.get(store, 'CleanupTimer')).to.equal(undefined);
  });

  it('stops when the store is disposed', async () => {
    const store = await bootStore({ db: { cleanupInterval: INTERVAL } });
    await store.dispose();

    clock.tick(INTERVAL);

    expect(sweep.called).to.equal(false);
  });

  it('logs a failed sweep and tries again on the next tick', async () => {
    const store = await bootStore({ db: { cleanupInterval: INTERVAL } });
    await saveExpired(store);
    sweep.restore();
    const failing = sinon.stub(store, 'cleanupExpired').rejects(new Error('database is gone'));

    const [, entries] = await logged(async () => {
      clock.tick(INTERVAL);
      await failing.firstCall.returnValue.catch(() => undefined);
      await new Promise((resolve) => setImmediate(resolve));
    });

    expect(entries.map((e) => e.level)).to.deep.equal([LogLevel.Error]);
    expect(entries[0].text).to.contain('Expired session cleanup failed').and.to.contain('database is gone');
    failing.restore();
    sweep = sinon.spy(store, 'cleanupExpired');
    clock.tick(INTERVAL);
    expect(await sweep.firstCall.returnValue).to.equal(1);
  });
});
