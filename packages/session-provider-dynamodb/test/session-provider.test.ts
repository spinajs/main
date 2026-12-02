import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { UserSession as Session, SessionExpirationProvider, decodeSessionData, encodeSessionData } from '@spinajs/authn-session';
import type { ISession } from '@spinajs/authn-session';
import { Injectable } from '@spinajs/di';
import { DateTime, Settings } from 'luxon';
import { runSessionProviderConformance, IConformanceExpiration, SessionProviderFactory } from '../../authn-session/test/conformance/session-provider-conformance.js';
import type { DynamoDbSessionProvider } from '../src/index.js';
import type { Item } from './fake-dynamo.js';
import { bootStore, disposeStore, fake, storedKeys } from './support.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const user = (id: string) => ({ type: 'user', id });
const SLIDING: IConformanceExpiration = { service: 'SlidingExpiration', ttl: 60 };
const ABSOLUTE: IConformanceExpiration = { service: 'AbsoluteExpiration', ttl: 60 };

async function makeProvider(expiration: IConformanceExpiration) {
  return bootStore({ expiration });
}

// The suite types the provider against authn-session's sources, the store against its build.
const conformanceFactory = makeProvider as unknown as SessionProviderFactory;

const session = (over: Partial<ISession>) => new Session({ Subject: user('u-1'), State: 'active', Expiration: DateTime.now().plus({ minutes: 10 }), Data: new Map<string, unknown>(), ...over });

const item = (id: string) => fake.items.get(id)!;
const ids = (list: ISession[]) => list.map((s) => s.SessionId).sort();

const CAPPED = { service: 'SlidingCappedExpiration', ttl: 30, maxLifetime: 60 };

@Injectable(SessionExpirationProvider)
class NeverExpiration extends SessionExpirationProvider {
  public initial(): DateTime | undefined {
    return undefined;
  }

  public renew(): DateTime | undefined {
    return undefined;
  }
}

const TOUCH_CONDITION = 'attribute_exists(#id) AND #state = :state AND (attribute_not_exists(#exp) OR #exp > :now) AND #cr = :cr';
const TOUCH_NAMES = { '#id': 'SessionId', '#state': 'State', '#exp': 'Expiration', '#data': 'Data', '#cr': 'Creation' };

const lastUpdate = () => fake.sent.filter((s) => s.command === 'UpdateItemCommand').at(-1)!.input;

async function restoreAt(store: DynamoDbSessionProvider, sessionId: string, at: DateTime): Promise<ISession | null> {
  const now = Settings.now;
  Settings.now = () => at.toMillis();
  try {
    return await store.restore(sessionId);
  } finally {
    Settings.now = now;
  }
}

async function touchAt(store: DynamoDbSessionProvider, view: ISession, at: DateTime): Promise<boolean> {
  const now = Settings.now;
  Settings.now = () => at.toMillis();
  try {
    return await store.touch(view);
  } finally {
    Settings.now = now;
  }
}

const ttlOf = (d: DateTime) => ({ N: `${d.toMillis() / 1000}` });

/** Runs `between` once, right before the first `command` of the store reaches the table. */
function before(command: string, between: () => void): void {
  let done = false;
  fake.around = async (name, _input, run) => {
    if (name === command && !done) {
      done = true;
      between();
    }
    return run();
  };
}

describe('dynamodb session provider', function () {
  this.timeout(15000);

  after(async () => {
    await disposeStore();
  });

  runSessionProviderConformance(conformanceFactory);

  describe('DynamoDbSessionProvider regressions', () => {
    it("deleteBySubject removes only the target subject's sessions, matched on the Subject attribute (B4)", async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      await store.save(session({ SessionId: 'b4-user1', Subject: user('1') }));
      await store.save(session({ SessionId: 'b4-user2', Subject: user('2') }));

      await store.deleteBySubject(user('1'));

      expect(await store.restore('b4-user1'), 'u1 session should be gone').to.be.null;
      expect(await store.restore('b4-user2'), 'u2 session must survive').to.not.be.null;
    });
  });

  describe('touch (one consistent GetItem, one conditional UpdateItem)', () => {
    it('SR-07 touch with an active view never extends a row stored as pending', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      const fixed = DateTime.now().plus({ minutes: 5 });
      await store.save(session({ SessionId: 't-pending', State: 'pending', Expiration: fixed }));

      const forged = session({ SessionId: 't-pending', State: 'active', Expiration: fixed });
      forged.Data.set('authn:facts', 'forged');
      expect(await store.touch(forged)).to.be.false;
      expect(forged.Expiration!.toMillis(), "the caller's view keeps its expiration").to.equal(fixed.toMillis());

      const after = (await store.restore('t-pending'))!;
      expect(after.State).to.equal('pending');
      expect(after.Expiration!.toMillis()).to.equal(fixed.toMillis());
      expect(after.Data.has('authn:facts'), 'nothing of the forged view is written').to.be.false;
    });

    it("touch never changes the stored Subject, ImpersonatorId or State, whatever the caller's view says", async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      await store.save(session({ SessionId: 't-identity', Subject: user('victim'), Impersonator: user('admin') }));
      const view = (await store.restore('t-identity'))!;
      view.Subject = user('other');
      view.Impersonator = undefined;

      expect(await store.touch(view)).to.be.true;
      expect(item('t-identity').Subject).to.deep.equal({ S: 'user:victim' });
      expect(item('t-identity').ImpersonatorId).to.deep.equal({ S: 'user:admin' });
      expect(item('t-identity').State).to.deep.equal({ S: 'active' });
    });

    it('touch writes the renewed Expiration as epoch seconds, the TTL attribute', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      await store.save(session({ SessionId: 't-ttl', Expiration: DateTime.now().plus({ seconds: 30 }) }));
      const view = (await store.restore('t-ttl'))!;
      expect(await store.touch(view)).to.be.true;

      expect(item('t-ttl').Expiration).to.deep.equal({ N: `${view.Expiration!.toMillis() / 1000}` });
      expect(Number(item('t-ttl').Expiration.N)).to.be.greaterThan(DateTime.now().plus({ minutes: 59 }).toSeconds());
    });

    it('touch keeps a never-expiring row never-expiring and still writes its Data', async () => {
      // Never-expiring only under a strategy that never expires: a finite one gives such a row its end (next case).
      const store = await bootStore({ expiration: { service: NeverExpiration.name } });
      await store.truncate();

      await store.save(session({ SessionId: 't-forever' }));
      delete fake.items.get('t-forever')!.Expiration;
      const view = (await store.restore('t-forever'))!;
      expect(view.Expiration).to.equal(undefined);
      view.Data.set('Ip', '203.0.113.4');

      expect(await store.touch(view)).to.be.false;
      expect(item('t-forever')).to.not.have.property('Expiration');
      expect(decodeSessionData(item('t-forever').Data.S).get('Ip')).to.equal('203.0.113.4');
    });

    it('touch under AbsoluteExpiration gives a row stored without Expiration the end Creation + ttl and still writes its Data', async () => {
      const store = await makeProvider(ABSOLUTE);
      await store.truncate();

      await store.save(session({ SessionId: 't-forever-abs' }));
      delete fake.items.get('t-forever-abs')!.Expiration;
      const view = (await store.restore('t-forever-abs'))!;
      expect(view.Expiration).to.equal(undefined);
      view.Data.set('Ip', '203.0.113.4');

      await store.touch(view);
      expect(item('t-forever-abs').Expiration).to.deep.equal({ N: `${view.Creation.plus({ minutes: 60 }).toMillis() / 1000}` });
      expect(decodeSessionData(item('t-forever-abs').Data.S).get('Ip')).to.equal('203.0.113.4');
    });

    it('SR-session idle timeout: touch never extends a row whose Expiration passed while DynamoDB still holds the item', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      await store.save(session({ SessionId: 't-lapsed', Expiration: DateTime.now().plus({ hours: 1 }) }));
      const view = (await store.restore('t-lapsed'))!;
      item('t-lapsed').Expiration = { N: `${Math.floor(DateTime.now().minus({ seconds: 2 }).toSeconds())}` };

      expect(await store.touch(view)).to.be.false;
      expect(await store.restore('t-lapsed')).to.be.null;
    });

    it('SR-session revocation: touch never re-creates a row deleted between the caller reading it and the write', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      await store.save(session({ SessionId: 't-race-del', Expiration: DateTime.now().plus({ seconds: 30 }) }));
      const view = (await store.restore('t-race-del'))!;
      before('UpdateItemCommand', () => fake.items.delete('t-race-del'));

      expect(await store.touch(view)).to.be.false;
      expect(fake.items.has('t-race-del'), 'a logout before the write stays in force').to.be.false;
    });

    it('SR-07 touch never extends a row that turned pending between the caller reading it and the write', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      const fixed = DateTime.now().plus({ seconds: 30 });
      await store.save(session({ SessionId: 't-race-state', Expiration: fixed }));
      const view = (await store.restore('t-race-state'))!;
      before('UpdateItemCommand', () => {
        item('t-race-state').State = { S: 'pending' };
      });

      expect(await store.touch(view)).to.be.false;
      expect((await store.restore('t-race-state'))!.Expiration!.toMillis()).to.equal(fixed.toMillis());
    });

    it('SR-07 a pending touch without Expiration writes its Data and keeps the stored expiration (A09)', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      const fixed = DateTime.now().plus({ minutes: 5 });
      await store.save(session({ SessionId: 't-pending-bare', State: 'pending', Expiration: fixed }));
      const stored = item('t-pending-bare').Expiration;

      const view = session({ SessionId: 't-pending-bare', State: 'pending', Expiration: undefined });
      view.Data.set('Ip', '203.0.113.7');
      expect(await store.touch(view)).to.be.false;

      expect(item('t-pending-bare').Expiration, 'without its TTL attribute the pending session never expires').to.deep.equal(stored);
      const after = (await store.restore('t-pending-bare'))!;
      expect(after.Expiration!.toMillis()).to.equal(fixed.toMillis());
      expect(after.Data.get('Ip')).to.equal('203.0.113.7');
      expect(await restoreAt(store, 't-pending-bare', fixed.plus({ seconds: 1 }))).to.be.null;
    });

    it('SR-07 a pending touch with a later Expiration keeps the stored expiration (A09)', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      const fixed = DateTime.now().plus({ minutes: 5 });
      await store.save(session({ SessionId: 't-pending-later', State: 'pending', Expiration: fixed }));
      const stored = item('t-pending-later').Expiration;

      expect(await store.touch(session({ SessionId: 't-pending-later', State: 'pending', Expiration: fixed.plus({ minutes: 2 }) }))).to.be.false;

      expect(item('t-pending-later').Expiration).to.deep.equal(stored);
      expect((await store.restore('t-pending-later'))!.Expiration!.toMillis()).to.equal(fixed.toMillis());
      expect(await restoreAt(store, 't-pending-later', fixed.plus({ seconds: 1 }))).to.be.null;
    });

    it('the UpdateItem sent for a pending touch has no #exp in its update and no :exp value', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      const fixed = DateTime.now().plus({ minutes: 5 });
      await store.save(session({ SessionId: 't-pending-request', State: 'pending', Expiration: fixed }));

      for (const Expiration of [undefined, fixed.plus({ minutes: 2 })]) {
        fake.sent.length = 0;
        expect(await store.touch(session({ SessionId: 't-pending-request', State: 'pending', Expiration }))).to.be.false;

        const update = lastUpdate();
        expect(update.UpdateExpression).to.equal('SET #data = :data');
        expect(update.ConditionExpression).to.equal(TOUCH_CONDITION);
        expect(update.ExpressionAttributeNames).to.deep.equal(TOUCH_NAMES);
        expect(update.ExpressionAttributeValues).to.have.all.keys(':state', ':now', ':data', ':cr');
        expect(update.ExpressionAttributeValues).to.deep.include({ ':state': { S: 'pending' }, ':cr': item('t-pending-request').Creation });
      }
    });

    it('a pending touch whose Expiration is not a valid instant writes Data only and returns false', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      const fixed = DateTime.now().plus({ minutes: 5 });
      await store.save(session({ SessionId: 't-pending-invalid', State: 'pending', Expiration: fixed }));
      const stored = item('t-pending-invalid').Expiration;
      fake.sent.length = 0;

      expect(await store.touch(session({ SessionId: 't-pending-invalid', State: 'pending', Expiration: DateTime.invalid('test') }))).to.be.false;

      expect(item('t-pending-invalid').Expiration).to.deep.equal(stored);
      expect(lastUpdate().UpdateExpression).to.equal('SET #data = :data');
    });

    it('an active touch whose renewal has no expiration still removes the stored expiration', async () => {
      const store = await bootStore({ expiration: { service: NeverExpiration.name } });
      await store.truncate();

      await store.save(session({ SessionId: 't-active-forever', Expiration: DateTime.now().plus({ minutes: 5 }) }));
      fake.sent.length = 0;

      expect(await store.touch(session({ SessionId: 't-active-forever', Expiration: undefined }))).to.be.true;

      expect(item('t-active-forever')).to.not.have.property('Expiration');
      const update = lastUpdate();
      expect(update.UpdateExpression).to.equal('SET #data = :data REMOVE #exp');
      expect(update.ConditionExpression).to.equal(TOUCH_CONDITION);
      expect(update.ExpressionAttributeNames).to.deep.equal(TOUCH_NAMES);
      expect(update.ExpressionAttributeValues).to.have.all.keys(':state', ':now', ':data', ':cr');
    });

    it('an active touch with a later Expiration keeps the stored end under AbsoluteExpiration', async () => {
      const store = await makeProvider(ABSOLUTE);
      await store.truncate();

      const fixed = DateTime.now().plus({ minutes: 5 });
      await store.save(session({ SessionId: 't-active-later', Expiration: fixed }));
      fake.sent.length = 0;

      await store.touch(session({ SessionId: 't-active-later', Expiration: fixed.plus({ minutes: 2 }) }));

      expect(item('t-active-later').Expiration).to.deep.equal({ N: `${fixed.toMillis() / 1000}` });
      const update = lastUpdate();
      expect(update.UpdateExpression).to.equal('SET #exp = :exp, #data = :data');
      expect(update.ConditionExpression).to.equal(TOUCH_CONDITION);
      expect(update.ExpressionAttributeNames).to.deep.equal(TOUCH_NAMES);
      expect(update.ExpressionAttributeValues).to.have.all.keys(':state', ':now', ':data', ':exp', ':cr');
      expect(update.ExpressionAttributeValues).to.deep.include({ ':exp': { N: `${fixed.toMillis() / 1000}` } });
    });
  });

  describe('touch renews the stored row; the view supplies only Data', () => {
    async function savedAbsolute(id: string) {
      const store = await makeProvider(ABSOLUTE);
      await store.truncate();
      const creation = DateTime.now();
      await store.save(session({ SessionId: id, Creation: creation, Expiration: undefined }));
      return { store, creation, end: creation.plus({ minutes: 60 }), view: (await store.restore(id))! };
    }

    async function expectEndKept(store: DynamoDbSessionProvider, id: string, end: DateTime) {
      expect(item(id).Expiration).to.deep.equal(ttlOf(end));
      expect((await store.restore(id))!.Expiration!.toMillis()).to.equal(end.toMillis());
      expect(await restoreAt(store, id, end.plus({ minutes: 1 }))).to.be.null;
    }

    it('absolute: a view with a later Expiration does not extend the session', async () => {
      const { store, end, view } = await savedAbsolute('r-later');
      view.Expiration = end.plus({ minutes: 7 });
      view.Data.set('Ip', '203.0.113.9');

      expect(await store.touch(view)).to.be.false;

      await expectEndKept(store, 'r-later', end);
      expect(view.Expiration.toMillis(), 'the view carries the written expiration').to.equal(end.toMillis());
      expect(decodeSessionData(item('r-later').Data.S).get('Ip'), 'the view still supplies Data').to.equal('203.0.113.9');
    });

    it('absolute: a view with Creation and Expiration +2 h does not extend the session', async () => {
      const { store, creation, end, view } = await savedAbsolute('r-moved');
      view.Creation = creation.plus({ hours: 2 });
      view.Expiration = end.plus({ hours: 2 });

      expect(await store.touch(view)).to.be.false;

      await expectEndKept(store, 'r-moved', end);
      expect(item('r-moved').Creation).to.deep.equal({ S: creation.toISO() });
    });

    it('capped: a view with Creation +2 h does not move the cap', async () => {
      const store = await bootStore({ expiration: CAPPED });
      await store.truncate();
      const creation = DateTime.now();
      await store.save(session({ SessionId: 'r-capped', Creation: creation, Expiration: undefined }));
      const view = (await store.restore('r-capped'))!;
      view.Creation = creation.plus({ hours: 2 });

      expect(await touchAt(store, view, creation.plus({ minutes: 20 }))).to.be.true;
      expect(item('r-capped').Expiration).to.deep.equal(ttlOf(creation.plus({ minutes: 50 })));

      expect(await touchAt(store, view, creation.plus({ minutes: 45 }))).to.be.true;
      expect(item('r-capped').Expiration, 'Creation + maxLifetime of the stored row').to.deep.equal(ttlOf(creation.plus({ minutes: 60 })));
      expect(await restoreAt(store, 'r-capped', creation.plus({ minutes: 61 }))).to.be.null;
    });

    it('absolute: a view with an earlier Expiration does not shorten the session', async () => {
      const { store, end, view } = await savedAbsolute('r-earlier');
      view.Expiration = end.minus({ minutes: 30 });

      expect(await store.touch(view)).to.be.false;

      await expectEndKept(store, 'r-earlier', end);
      expect(await restoreAt(store, 'r-earlier', end.minus({ minutes: 1 }))).to.not.be.null;
    });

    it('sliding still renews to now + ttl and returns true', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      await store.save(session({ SessionId: 'r-sliding', Expiration: DateTime.now().plus({ minutes: 5 }) }));
      const view = (await store.restore('r-sliding'))!;
      view.Creation = view.Creation.plus({ hours: 2 });
      view.Expiration = DateTime.now().plus({ hours: 5 });
      const at = DateTime.now().plus({ minutes: 1 });

      expect(await touchAt(store, view, at)).to.be.true;

      const renewed = at.plus({ minutes: 60 });
      expect(item('r-sliding').Expiration).to.deep.equal(ttlOf(renewed));
      expect(view.Expiration.toMillis(), 'the view carries the written expiration').to.equal(renewed.toMillis());
      expect((await store.restore('r-sliding'))!.Expiration!.toMillis()).to.equal(renewed.toMillis());
    });

    it('touch reads the stored row with one strongly consistent GetItem before its one UpdateItem', async () => {
      const { store, view } = await savedAbsolute('r-read');
      fake.sent.length = 0;

      await store.touch(view);

      expect(fake.sent.map((s) => s.command)).to.deep.equal(['GetItemCommand', 'UpdateItemCommand']);
      expect(fake.sent[0].input).to.deep.equal({ TableName: 'rbac_sessions', Key: { SessionId: { S: 'r-read' } }, ConsistentRead: true });
    });

    it('the UpdateItem of an active renewal sets #exp from the stored row, conditioned on the Creation read', async () => {
      const { store, creation, end, view } = await savedAbsolute('r-request');
      view.Creation = creation.plus({ hours: 2 });
      view.Expiration = end.plus({ hours: 1 });
      fake.sent.length = 0;

      await store.touch(view);

      const update = lastUpdate();
      expect(update.UpdateExpression).to.equal('SET #exp = :exp, #data = :data');
      expect(update.ConditionExpression).to.equal(TOUCH_CONDITION);
      expect(update.ExpressionAttributeNames).to.deep.equal(TOUCH_NAMES);
      expect(update.ExpressionAttributeValues).to.have.all.keys(':state', ':now', ':data', ':exp', ':cr');
      expect(update.ExpressionAttributeValues).to.deep.include({ ':state': { S: 'active' }, ':exp': ttlOf(end), ':cr': { S: creation.toISO() } });
    });

    it('a stored Creation written with another offset still renews: the write compares the raw stored value', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      await store.save(session({ SessionId: 't-cr-offset' }));
      const other = DateTime.fromISO(item('t-cr-offset').Creation.S!).setZone('UTC+5').toISO()!;
      item('t-cr-offset').Creation = { S: other };

      expect(await store.touch(session({ SessionId: 't-cr-offset' }))).to.be.true;
      expect(lastUpdate().ExpressionAttributeValues).to.deep.include({ ':cr': { S: other } });
      expect(item('t-cr-offset').Creation).to.deep.equal({ S: other });
    });

    const UNUSABLE: [string, (id: string) => void][] = [
      ['missing', (id) => fake.items.delete(id)],
      [
        'without a readable Subject',
        (id) => {
          item(id).Subject = { S: 'no-type' };
        },
      ],
      [
        'whose Data does not decode',
        (id) => {
          item(id).Data = { S: '{not json' };
        },
      ],
      [
        'stored in another State',
        (id) => {
          item(id).State = { S: 'pending' };
        },
      ],
      [
        'that has expired',
        (id) => {
          item(id).Expiration = ttlOf(DateTime.now().minus({ seconds: 1 }));
        },
      ],
      [
        'whose stored Creation is not a valid instant',
        (id) => {
          item(id).Creation = { S: 'not a date' };
        },
      ],
      [
        'without Creation',
        (id) => {
          delete item(id).Creation;
        },
      ],
      [
        'whose stored Creation is a number',
        (id) => {
          item(id).Creation = { N: '2099' };
        },
      ],
      [
        'whose stored Creation is NULL',
        (id) => {
          item(id).Creation = { NULL: true };
        },
      ],
      [
        'whose stored Creation is empty text',
        (id) => {
          item(id).Creation = { S: '' };
        },
      ],
    ];

    for (const [name, change] of UNUSABLE) {
      it(`touch of a row ${name} returns false and sends no write`, async () => {
        const store = await makeProvider(SLIDING);
        await store.truncate();
        await store.save(session({ SessionId: 'r-unusable' }));
        const view = (await store.restore('r-unusable'))!;
        const expiration = view.Expiration;
        change('r-unusable');
        const stored = structuredClone(fake.items.get('r-unusable'));
        fake.sent.length = 0;

        expect(await store.touch(view)).to.be.false;

        expect(fake.sent.map((s) => s.command)).to.deep.equal(['GetItemCommand']);
        expect(fake.items.get('r-unusable')).to.deep.equal(stored);
        expect(view.Expiration).to.equal(expiration);
      });
    }

    const RACES: [string, (id: string) => void][] = [
      ['deleted', (id) => fake.items.delete(id)],
      [
        'expired',
        (id) => {
          item(id).Expiration = ttlOf(DateTime.now().minus({ seconds: 1 }));
        },
      ],
      [
        'turned pending',
        (id) => {
          item(id).State = { S: 'pending' };
        },
      ],
      [
        're-created with another Creation',
        (id) => {
          fake.items.set(id, { ...item(id), Creation: { S: DateTime.now().plus({ seconds: 1 }).toISO() }, Data: { S: encodeSessionData(new Map([['fresh', true]])) } });
        },
      ],
    ];

    for (const [name, change] of RACES) {
      it(`touch writes nothing when the row is ${name} between its GetItem and its UpdateItem`, async () => {
        const store = await makeProvider(SLIDING);
        await store.truncate();
        await store.save(session({ SessionId: 'r-race' }));
        const view = (await store.restore('r-race'))!;
        const expiration = view.Expiration;
        view.Data.set('Ip', '203.0.113.10');
        let raced: Item | undefined;
        before('UpdateItemCommand', () => {
          change('r-race');
          raced = structuredClone(fake.items.get('r-race'));
        });

        expect(await store.touch(view)).to.be.false;

        expect(fake.sent.map((s) => s.command).slice(-2)).to.deep.equal(['GetItemCommand', 'UpdateItemCommand']);
        expect(fake.items.get('r-race')).to.deep.equal(raced);
        expect(view.Expiration).to.equal(expiration);
      });
    }
  });

  describe('deleteBySubject / listBySubject (consistent Scan)', () => {
    it('SR-session revocation: deleteBySubject also ends a row saved for the subject while it runs (rotation racing a ban)', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      await store.save(session({ SessionId: 'd-old', Subject: user('banned') }));

      let scans = 0;
      fake.around = async (name, _input, run) => {
        const result = await run();
        if (name === 'ScanCommand' && scans++ === 0) {
          fake.items.set('d-rotated', { ...item('d-old'), SessionId: { S: 'd-rotated' } });
        }
        return result;
      };

      expect(await store.deleteBySubject(user('banned'))).to.equal(2);
      expect(fake.items.has('d-rotated')).to.be.false;
    });

    it('deleteBySubject does not count an item that a concurrent logout deleted first', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      await store.save(session({ SessionId: 'd-gone', Subject: user('raced') }));
      before('DeleteItemCommand', () => fake.items.delete('d-gone'));

      expect(await store.deleteBySubject(user('raced'))).to.equal(0);
    });

    it('pages through the whole table', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      fake.pageSize = 1;

      for (let i = 0; i < 5; i++) {
        await store.save(session({ SessionId: `p-own-${i}`, Subject: user('paged') }));
        await store.save(session({ SessionId: `p-other-${i}`, Subject: user('other') }));
      }

      expect(ids(await store.listBySubject(user('paged')))).to.have.length(5);
      expect(await store.deleteBySubject(user('paged'))).to.equal(5);
      expect((await storedKeys(store)).sort()).to.deep.equal([0, 1, 2, 3, 4].map((i) => `p-other-${i}`));
    });

    it('deleteBySubject also removes the expired rows of the subject, counting only the live ones', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      await store.save(session({ SessionId: 'e-live', Subject: user('e') }));
      await store.save(session({ SessionId: 'e-dead', Subject: user('e'), Expiration: DateTime.now().minus({ minutes: 1 }) }));

      expect(await store.deleteBySubject(user('e'))).to.equal(1);
      expect(await storedKeys(store)).to.deep.equal([]);
    });

    it('SR-session revocation: every read is strongly consistent, so a delete is seen at once', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      await store.save(session({ SessionId: 'c-1', Subject: user('c') }));
      fake.sent.length = 0;

      await store.restore('c-1');
      await store.listBySubject(user('c'), { includeImpersonations: true });
      await store.deleteBySubject(user('c'));
      await store.truncate();

      const reads = fake.sent.filter((s) => s.command === 'GetItemCommand' || s.command === 'ScanCommand');
      expect(reads.length).to.be.greaterThan(3);
      for (const read of reads) {
        expect(read.input.ConsistentRead, `${read.command} reads consistently`).to.equal(true);
      }
    });

    it('an item whose Data does not decode keeps the owner its own attributes give', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      await store.save(session({ SessionId: 'bad-data', Subject: user('u-bad') }));
      item('bad-data').Data = { S: '{not json' };

      const listed = await store.listBySubject(user('u-bad'));
      expect(ids(listed)).to.deep.equal(['bad-data']);
      expect(listed[0].Data.size).to.equal(0);
      expect(await store.deleteBySubject(user('u-bad'))).to.equal(1);
    });

    it('an Expiration that is not a number counts as passed', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      await store.save(session({ SessionId: 'bad-exp', Subject: user('u-exp') }));
      item('bad-exp').Expiration = { S: 'tomorrow' };

      expect(await store.restore('bad-exp')).to.be.null;
      expect(await store.listBySubject(user('u-exp'))).to.deep.equal([]);
    });

  });
});
