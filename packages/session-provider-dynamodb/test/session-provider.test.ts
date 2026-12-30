import { createHash } from 'crypto';
import { inspect } from 'util';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DefaultSessionIssuer, UserSession as Session, SessionExpirationProvider, decodeSessionData, encodeSessionData, storageKeyOf } from '@spinajs/authn-session';
import type { ISession } from '@spinajs/authn-session';
import type { AuthnFacts } from '@spinajs/authn/contracts';
import type { AttributeValue } from '@aws-sdk/client-dynamodb';
import { DI, Injectable } from '@spinajs/di';
import { LogLevel } from '@spinajs/log';
import type { ILogEntry, MemoryTarget } from '@spinajs/log';
import { DateTime, Settings } from 'luxon';
import { runSessionProviderConformance, runSingleEntryTouchConformance, IConformanceExpiration, SessionProviderFactory } from '../../authn-session/test/conformance/session-provider-conformance.js';
import type { Item } from '@spinajs/dynamodb/testing';
import type { DynamoDbSessionProvider } from '../src/index.js';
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

@Injectable(SessionExpirationProvider)
class EpochRenewal extends SessionExpirationProvider {
  public initial(): DateTime | undefined {
    return undefined;
  }

  public renew(): DateTime | undefined {
    return DateTime.fromMillis(0, { zone: 'utc' });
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

/** What another request does to one entry of the stored Data. */
function storeEntry(id: string, key: string, value: unknown): void {
  item(id).Data = { S: encodeSessionData(decodeSessionData(item(id).Data.S).set(key, value)) };
}

/** Another entry is stored right before the first UpdateItem, so that write is lost; `between` runs before the store reads again. */
function loseFirstWrite(id: string, between: () => unknown): void {
  let lost = false;
  fake.around = async (name, _input, run) => {
    if (name !== 'UpdateItemCommand' || lost) {
      return run();
    }
    lost = true;
    storeEntry(id, 'cart', 7);
    try {
      return await run();
    } finally {
      await between();
    }
  };
}

const commands = () => fake.sent.map((s) => s.command);
const facts = (): AuthnFacts => ({ method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date() });

describe('dynamodb session provider', function () {
  this.timeout(15000);

  after(async () => {
    await disposeStore();
  });

  runSessionProviderConformance(conformanceFactory);
  runSingleEntryTouchConformance(conformanceFactory);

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

    /** An impersonated session from IdP session ek-1 in tenant acme, with one attribute rewritten after the caller read it (undefined removes it). */
    async function savedWith(store: DynamoDbSessionProvider, id: string, attribute: string, value: AttributeValue | undefined): Promise<ISession> {
      await store.save(session({ SessionId: id, Subject: user('u-42'), Impersonator: user('admin'), ExternalKey: 'ek-1', Tenant: 'acme' }));
      const view = (await store.restore(id))!;
      if (value === undefined) {
        delete item(id)[attribute];
      } else {
        item(id)[attribute] = value;
      }
      return view;
    }

    const REVOCATIONS: [attribute: string, readable: AttributeValue, revoke: (store: DynamoDbSessionProvider) => Promise<number>, unreadable: [string, AttributeValue][]][] = [
      [
        'ImpersonatorId',
        { S: 'user:admin' },
        (store) => store.deleteBySubject(user('admin'), { includeImpersonations: true }),
        [['empty text', { S: '' }], ['text without a type', { S: 'admin' }], ['an empty type', { S: ':admin' }], ['an empty id', { S: 'user:' }], ['a type with a bare %', { S: 'user%x:admin' }], ['a number', { N: '0' }], ['null', { NULL: true }], ['a boolean', { BOOL: false }], ['a map', { M: {} }], ['a list', { L: [] }]],
      ],
      ['ExternalKey', { S: 'ek-1' }, (store) => store.deleteByExternalKey('ek-1'), [['a number', { N: '1' }], ['null', { NULL: true }], ['a boolean', { BOOL: true }], ['a map', { M: {} }], ['a list', { L: [] }]]],
      ['Tenant', { S: 'acme' }, (store) => store.deleteByTenant('acme'), [['a number', { N: '1' }], ['null', { NULL: true }], ['a boolean', { BOOL: true }], ['a map', { M: {} }], ['a list', { L: [] }]]],
    ];

    for (const [attribute, readable, revoke, unreadable] of REVOCATIONS) {
      it(`a present but unreadable ${attribute} ends the session, so the revocation that cannot find it leaves nothing usable`, async () => {
        const store = await makeProvider(SLIDING);
        await store.truncate();

        for (const [label, value] of [['readable', readable], ['absent', undefined], ...unreadable] as [string, AttributeValue | undefined][]) {
          const id = `r-${attribute}-${label.replace(/\W+/g, '-')}`;
          const view = await savedWith(store, id, attribute, value);
          const stored = item(id).Expiration;

          expect(await revoke(store), `${label}: revoked and counted`).to.equal(value === readable ? 1 : 0);
          const restored = await store.restore(id);
          if (value === undefined) {
            expect(restored, `${label}: untouched by the revocation`).to.not.be.null;
          } else {
            expect(restored, label).to.equal(null);
            expect(await store.touch(view), `${label}: touch`).to.be.false;
          }
          if (value !== undefined && value !== readable) {
            expect(item(id).Expiration, `${label}: not extended`).to.deep.equal(stored);
          }

          const listed = `${id}-listed`;
          await savedWith(store, listed, attribute, value);
          expect(ids(await store.listBySubject(user('u-42'))).includes(listed), `${label}: listed`).to.equal(value === readable || value === undefined);
          await store.delete(listed);
        }

        expect(await store.deleteBySubject(user('u-42')), 'the subject revocation counts only the absent one').to.equal(1);
        expect(await storedKeys(store), 'and deletes every unreadable one').to.deep.equal([]);
      });
    }

    it('a Subject with an empty id is unreadable like any other, not the principal user:""', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      await store.save(session({ SessionId: 'r-subject-empty-id', Subject: user('u-42') }));
      item('r-subject-empty-id').Subject = { S: 'user:' };

      expect(await store.restore('r-subject-empty-id')).to.equal(null);
      expect(await store.listBySubject(user(''))).to.deep.equal([]);
    });

    it('a Subject whose type has a bare % (principalKey never writes one) is no owner; its escaped form still reads', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      const owner = { type: 'user%x', id: 'admin' };
      await store.save(session({ SessionId: 'r-sx60-escaped', Subject: owner }));
      await store.save(session({ SessionId: 'r-sx60-bare', Subject: owner }));
      expect(item('r-sx60-bare').Subject, 'the form principalKey writes').to.deep.equal({ S: 'user%25x:admin' });
      item('r-sx60-bare').Subject = { S: 'user%x:admin' };

      expect(await store.restore('r-sx60-bare'), 'read as a live session its own revocation cannot match').to.equal(null);
      expect((await store.restore('r-sx60-escaped'))?.Subject).to.deep.equal(owner);
      expect(await store.deleteBySubject(owner)).to.equal(1);
    });

    it('an ExternalKey that is the empty string is a key like any other', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      await store.save(session({ SessionId: 'r-ext-empty', Subject: user('u-42'), ExternalKey: '' }));

      expect((await store.restore('r-ext-empty'))?.ExternalKey).to.equal('');
      expect(await store.deleteByExternalKey('')).to.equal(1);
    });

    it('an unreadable ImpersonatorId or ExternalKey is logged once per read, naming the subject and the attribute and never the session id', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      for (const attribute of ['ImpersonatorId', 'ExternalKey']) {
        const id = `r-warn-${attribute}-bearer-key`;
        await savedWith(store, id, attribute, { N: '0' });
        const [restored, entries] = await logged(() => store.restore(id));

        expect(restored).to.equal(null);
        expect(entries, attribute).to.have.length(1);
        expect(entries[0].Level, attribute).to.equal(LogLevel.Warn);
        expect(whole(entries[0])).to.contain('user:u-42').and.to.contain(attribute).and.to.not.contain(id);
      }
    });

    /** The storage key of a session id, as the issuer derives it, saved with undecodable Data. */
    async function undecodable(store: DynamoDbSessionProvider, raw: string): Promise<string> {
      const key = createHash('sha256').update(raw).digest('hex');
      await store.save(session({ SessionId: key, Subject: user('u-42') }));
      // The Map reviver's TypeError quotes this whole value.
      item(key).Data = { S: `{"dataType":"Map","value":["${STORED_DATA}"]}` };
      return key;
    }

    const STORED_DATA = 'refresh-token-kept-in-the-stored-data';

    /** The result of `run` and every log entry it wrote. */
    async function logged<T>(run: () => Promise<T>): Promise<[T, ILogEntry[]]> {
      const memory = DI.resolve<MemoryTarget>('MemoryTarget');
      memory.clear();
      return [await run(), memory.getRecords()];
    }

    /** The entry as text, fields included. */
    const whole = (entry: ILogEntry) => inspect(entry, { depth: null });

    const runsOf = (secret: string) => Array.from({ length: secret.length - 7 }, (_, i) => secret.slice(i, i + 8));

    function expectNamesSubjectOnly(entries: ILogEntry[], secrets: string[]) {
      expect(entries).to.have.length(1);
      const line = whole(entries[0]);
      expect([...secrets, STORED_DATA].flatMap(runsOf).filter((run) => line.includes(run)), 'runs of the session id, its storage key or the stored Data').to.deep.equal([]);
      expect(line).to.contain('user:u-42').and.to.contain('Data');
    }

    it('restore of an item whose Data does not decode answers null and logs the subject and Data, never the session id or its storage key', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      const raw = 'raw-id-of-the-cookie-restore';
      const key = await undecodable(store, raw);

      const [restored, entries] = await logged(() => store.restore(key));
      expect(restored).to.equal(null);
      expectNamesSubjectOnly(entries, [raw, key]);

      item(key).Subject = { N: '0' };
      const [unowned, none] = await logged(() => store.restore(key));
      expect(unowned, 'an unreadable Subject reads as absent').to.equal(null);
      expect(none, 'and is not logged, as everywhere in this store').to.deep.equal([]);
    });

    it('a listing reads an item whose Data does not decode with an empty Data and logs the subject and Data, never the session id or its storage key', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      const raw = 'raw-id-of-the-cookie-listing';
      const key = await undecodable(store, raw);

      const [listed, entries] = await logged(() => store.listBySubject(user('u-42')));
      expect(ids(listed)).to.deep.equal([key]);
      expect(listed[0].Data.size).to.equal(0);
      expectNamesSubjectOnly(entries, [raw, key]);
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

    // DynamoDB's TTL ignores a value more than five years in the past, so the epoch would keep the item for ever.
    describe('an Expiration at or before now is written as now, inside the TTL window', () => {
      const nearNow = (n: string | undefined) => Math.abs(Number(n) - DateTime.now().toSeconds());
      const PASSED: [string, () => DateTime][] = [
        ['the epoch', () => DateTime.fromMillis(0, { zone: 'utc' })],
        ['ten years ago', () => DateTime.now().minus({ years: 10 })],
        ['a minute ago', () => DateTime.now().minus({ minutes: 1 })],
        ['an invalid DateTime', () => DateTime.invalid('test')],
      ];

      for (const [label, at] of PASSED) {
        it(`save of ${label}`, async () => {
          const store = await makeProvider(SLIDING);
          await store.truncate();

          await store.save(session({ SessionId: 't-passed', Expiration: at() }));

          expect(nearNow(item('t-passed').Expiration.N), `N: ${item('t-passed').Expiration.N}`).to.be.lessThan(1);
          expect(await store.restore('t-passed')).to.equal(null);
        });
      }

      it('save of a future Expiration still writes it verbatim', async () => {
        const store = await makeProvider(SLIDING);
        await store.truncate();
        const end = DateTime.now().plus({ minutes: 5 });

        await store.save(session({ SessionId: 't-future', Expiration: end }));

        expect(item('t-future').Expiration).to.deep.equal(ttlOf(end));
      });

      it('touch whose renewal has already passed', async () => {
        const store = await bootStore({ expiration: { service: EpochRenewal.name } });
        await store.truncate();
        await store.save(session({ SessionId: 't-renewed-passed', Expiration: DateTime.now().plus({ minutes: 5 }) }));
        const view = (await store.restore('t-renewed-passed'))!;

        await store.touch(view);

        expect(nearNow(item('t-renewed-passed').Expiration.N), `N: ${item('t-renewed-passed').Expiration.N}`).to.be.lessThan(1);
        expect(await store.restore('t-renewed-passed')).to.equal(null);
      });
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

    for (const [name, change, only] of UNUSABLE.flatMap(([n, c]) => [[n, c], [n, c, 'Ip']] as [string, (id: string) => void, string?][])) {
      it(`touch${only ? ' of one entry' : ''} of a row ${name} returns false and sends no write`, async () => {
        const store = await makeProvider(SLIDING);
        await store.truncate();
        await store.save(session({ SessionId: 'r-unusable' }));
        const view = (await store.restore('r-unusable'))!;
        const expiration = view.Expiration;
        change('r-unusable');
        const stored = structuredClone(fake.items.get('r-unusable'));
        fake.sent.length = 0;

        expect(await store.touch(view, only)).to.be.false;

        expect(commands()).to.deep.equal(['GetItemCommand']);
        expect(fake.items.get('r-unusable')).to.deep.equal(stored);
        expect(view.Expiration).to.equal(expiration);
      });
    }

    // The condition of the write can never hold for these rows, so touch must not try it again and again.
    const UNLIKE_THE_VIEW: [string, Partial<ISession>, (id: string) => void][] = [
      ['a State of NULL', { State: 'pending' }, (id) => Object.assign(item(id), { State: { NULL: true } })],
      ['no State', { State: 'pending' }, (id) => delete item(id).State],
      ['an unknown State', { State: 'pending' }, (id) => Object.assign(item(id), { State: { S: 'other' } })],
      ['another Impersonator', { Impersonator: user('helper') }, (id) => Object.assign(item(id), { ImpersonatorId: { S: 'user:other' } })],
      ['no Impersonator any more', { Impersonator: user('helper') }, (id) => delete item(id).ImpersonatorId],
      ['another ExternalKey', { ExternalKey: 'ek-1' }, (id) => Object.assign(item(id), { ExternalKey: { S: 'ek-2' } })],
    ];

    for (const [name, over, change] of UNLIKE_THE_VIEW) {
      it(`touch of a row stored with ${name} returns false after one read`, async () => {
        const store = await makeProvider(SLIDING);
        await store.truncate();
        await store.save(session({ SessionId: 'r-unlike', ...over }));
        const view = (await store.restore('r-unlike'))!;
        change('r-unlike');
        const stored = structuredClone(item('r-unlike'));

        for (const only of [undefined, 'Ip']) {
          fake.sent.length = 0;
          expect(await store.touch(view, only)).to.be.false;
          expect(commands()).to.deep.equal(['GetItemCommand']);
        }
        expect(item('r-unlike')).to.deep.equal(stored);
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
      ['given another ImpersonatorId', (id) => Object.assign(item(id), { ImpersonatorId: { S: 'user:other' } })],
      ['given another ExternalKey', (id) => Object.assign(item(id), { ExternalKey: { S: 'ek-2' } })],
    ];

    for (const [name, change, only] of RACES.flatMap(([n, c]) => [[n, c], [n, c, 'Ip']] as [string, (id: string) => void, string?][])) {
      it(`touch${only ? ' of one entry' : ''} writes nothing when the row is ${name} between its GetItem and its UpdateItem`, async () => {
        const store = await makeProvider(SLIDING);
        await store.truncate();
        await store.save(session({ SessionId: 'r-race', Impersonator: user('helper'), ExternalKey: 'ek-1' }));
        const view = (await store.restore('r-race'))!;
        const expiration = view.Expiration;
        view.Data.set('Ip', '203.0.113.10');
        let raced: Item | undefined;
        before('UpdateItemCommand', () => {
          change('r-race');
          raced = structuredClone(fake.items.get('r-race'));
        });
        fake.sent.length = 0;

        expect(await store.touch(view, only)).to.be.false;

        expect(commands(), 'the store reads again after the lost write').to.deep.equal(['GetItemCommand', 'UpdateItemCommand', 'GetItemCommand']);
        expect(fake.items.get('r-race')).to.deep.equal(raced);
        expect(view.Expiration).to.equal(expiration);
      });
    }
  });

  describe('touch of one entry keeps what another request stored meanwhile', () => {
    async function savedView(id: string, over: Partial<ISession> = {}) {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      await store.save(session({ SessionId: id, Data: new Map<string, unknown>([['theme', 'light']]), ...over }));
      const view = (await store.restore(id))!;
      view.Data.set('Ip', '203.0.113.11');
      fake.sent.length = 0;
      return { store, view };
    }

    async function issued() {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      const issuer = await DI.resolve(DefaultSessionIssuer);
      const handle = await issuer.issue(user('u-set'), facts());
      return { store, issuer, handle, id: storageKeyOf(handle.id) };
    }

    const stored = (id: string) => decodeSessionData(item(id).Data.S);

    it('the UpdateItem is conditioned on the Data read, also for a pending session', async () => {
      for (const [State, update] of [['active', 'SET #exp = :exp, #data = :data'], ['pending', 'SET #data = :data']] as const) {
        const { store, view } = await savedView('o-request', { State });
        const read = item('o-request').Data;

        await store.touch(view, 'Ip');

        const sent = lastUpdate();
        expect(sent.UpdateExpression).to.equal(update);
        expect(sent.ConditionExpression).to.equal(`${TOUCH_CONDITION} AND #data = :read`);
        expect(sent.ExpressionAttributeNames).to.deep.equal(TOUCH_NAMES);
        expect(sent.ExpressionAttributeValues).to.deep.include({ ':read': read, ':data': item('o-request').Data });
      }
    });

    it('another entry stored between the read and the write stays, and the session is renewed in a second round', async () => {
      const { store, view } = await savedView('o-other');
      before('UpdateItemCommand', () => {
        storeEntry('o-other', 'theme', 'dark');
        storeEntry('o-other', 'cart', 7);
      });

      expect(await store.touch(view, 'Ip')).to.be.true;

      expect([...stored('o-other')].sort()).to.deep.equal([['Ip', '203.0.113.11'], ['cart', 7], ['theme', 'dark']]);
      expect(commands()).to.deep.equal(['GetItemCommand', 'UpdateItemCommand', 'GetItemCommand', 'UpdateItemCommand']);
      expect(item('o-other').Expiration).to.deep.equal(ttlOf(view.Expiration!));
    });

    it('a row re-created between the read and the write keeps its Data, gets the entry and is renewed from its own Creation', async () => {
      const store = await bootStore({ expiration: CAPPED });
      await store.truncate();
      const minutesAgo = (minutes: number) => DateTime.now().minus({ minutes });
      await store.save(session({ SessionId: 'o-again', Creation: minutesAgo(35) }));
      const view = (await store.restore('o-again'))!;
      view.Data.set('Ip', '203.0.113.11');
      const creation = minutesAgo(45);
      before('UpdateItemCommand', () => {
        item('o-again').Creation = { S: creation.toISO() };
        storeEntry('o-again', 'theme', 'dark');
      });

      expect(await store.touch(view, 'Ip')).to.be.true;

      expect([...stored('o-again')].sort()).to.deep.equal([['Ip', '203.0.113.11'], ['theme', 'dark']]);
      expect(item('o-again').Expiration).to.deep.equal(ttlOf(creation.plus({ minutes: CAPPED.maxLifetime })));
    });

    it('the same entry stored between the read and the write stays, without a second write', async () => {
      const { store, view } = await savedView('o-same');
      before('UpdateItemCommand', () => storeEntry('o-same', 'Ip', '203.0.113.99'));

      expect(await store.touch(view, 'Ip')).to.be.false;

      expect(stored('o-same').get('Ip')).to.equal('203.0.113.99');
      expect(commands()).to.deep.equal(['GetItemCommand', 'UpdateItemCommand', 'GetItemCommand']);
    });

    const BETWEEN_ROUNDS: [string, (store: DynamoDbSessionProvider, id: string) => unknown][] = [
      ['delete', (store, id) => store.delete(id)],
      ['deleteBySubject', (store) => store.deleteBySubject(user('u-1'))],
      ['a change of State', (_store, id) => Object.assign(item(id), { State: { S: 'pending' } })],
      ['Data that does not decode', (_store, id) => Object.assign(item(id), { Data: { S: '{not json' } })],
    ];

    for (const [name, change] of BETWEEN_ROUNDS) {
      it(`${name} between two rounds: touch returns false and writes nothing`, async () => {
        const { store, view } = await savedView('o-between');
        let left: Item | undefined;
        loseFirstWrite('o-between', async () => {
          await change(store, 'o-between');
          left = structuredClone(fake.items.get('o-between'));
        });

        expect(await store.touch(view, 'Ip')).to.be.false;

        expect(commands().filter((c) => c === 'UpdateItemCommand')).to.have.length(1);
        expect(fake.items.get('o-between')).to.deep.equal(left);
      });
    }

    const ENDED: [string, (store: DynamoDbSessionProvider, id: string) => unknown][] = [
      ['delete', (store, id) => store.delete(id)],
      ['deleteBySubject', (store) => store.deleteBySubject(user('u-set'))],
    ];

    for (const [name, end] of ENDED) {
      it(`issuer.set throws when ${name} ends the session between two rounds`, async () => {
        const { store, issuer, handle, id } = await issued();
        loseFirstWrite(id, () => end(store, id));

        await expect(issuer.set(handle, 'theme', 'dark')).to.be.rejectedWith('Unknown or expired session');
        expect(fake.items.has(id)).to.be.false;
      });
    }

    it('touch and issuer.set throw after ten lost writes', async () => {
      const { store, issuer, handle, id } = await issued();
      const view = (await store.restore(id))!;
      let writes = 0;
      fake.around = async (name, _input, run) => {
        if (name === 'UpdateItemCommand') {
          storeEntry(id, 'cart', ++writes);
        }
        return run();
      };

      await expect(store.touch(view, 'theme')).to.be.rejectedWith('10 times in a row');
      expect(writes).to.equal(10);
      await expect(issuer.set(handle, 'theme', 'dark')).to.be.rejectedWith('10 times in a row');
      expect(stored(id).has('theme')).to.be.false;
    });

    it('30 parallel restores of a session due for renewal and one set: no error, the value stays', async () => {
      const { issuer, handle, id } = await issued();
      const due = DateTime.now().plus({ minutes: 5 });
      const now = Settings.now;
      Settings.now = () => due.toMillis();
      let started = false;
      fake.around = async (name, _input, run) => {
        if (name === 'UpdateItemCommand' && !started) {
          started = true;
          await issuer.set(handle, 'theme', 'dark');
        }
        return run();
      };
      try {
        const restored = await Promise.all(Array.from({ length: 30 }, () => issuer.restore(handle.id)));
        expect(restored.filter((s) => s === null)).to.deep.equal([]);
      } finally {
        Settings.now = now;
      }

      expect(stored(id).get('theme')).to.equal('dark');
      expect(item(id).Expiration).to.deep.equal(ttlOf(due.plus({ minutes: 60 })));
    });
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

    const ENDS_MOVED: [string, (store: DynamoDbSessionProvider) => Promise<number>][] = [
      ['deleteBySubject', (store) => store.deleteBySubject(user('banned'))],
      ['deleteByExternalKey', (store) => store.deleteByExternalKey('ek-banned')],
      ['deleteByTenant', (store) => store.deleteByTenant('acme')],
    ];

    for (const [name, revoke] of ENDS_MOVED) {
      it(`${name} also ends a session that gets a new id while a scan reads its pages`, async () => {
        const store = await makeProvider(SLIDING);
        await store.truncate();
        fake.pageSize = 1;
        await store.save(session({ SessionId: 'm-1-other', Subject: user('other') }));
        await store.save(session({ SessionId: 'm-2-old', Subject: user('banned'), ExternalKey: 'ek-banned', Tenant: 'acme' }));

        let scans = 0;
        fake.around = async (command, _input, run) => {
          const result = await run();
          if (command === 'ScanCommand' && scans++ === 0) {
            // The new id sorts before the page just read, the old one is gone before its page: this scan sees neither.
            fake.items.set('m-0-new', { ...item('m-2-old'), SessionId: { S: 'm-0-new' } });
            fake.items.delete('m-2-old');
          }
          return result;
        };

        expect(await revoke(store)).to.equal(1);
        expect([...fake.items.keys()]).to.deep.equal(['m-1-other']);
      });
    }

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

  describe('an item stored without Expiration', () => {
    async function boot() {
      const store = await bootStore({ expiration: ABSOLUTE, pendingTtlSeconds: 300 });
      await store.truncate();
      return { store, issuer: await DI.resolve(DefaultSessionIssuer) };
    }

    it('elevate of a pending row stored with NULL is refused', async () => {
      const { store, issuer } = await boot();
      const pd = await issuer.issue(user('u-null'), facts(), { pending: { steps: ['totp'] } });
      delete item(storageKeyOf(pd.id)).Expiration;

      await expect(issuer.elevate(pd, { mfa: ['totp'] }), 'one MFA code would give an aal2 session that never expires').to.be.rejected;
      expect(await issuer.restore(pd.id)).to.be.null;
      expect(await store.listBySubject(user('u-null'))).to.deep.equal([]);
    });

    it('an active row stored without Expiration stays live', async () => {
      const { store, issuer } = await boot();
      const active = await issuer.issue(user('u-forever'), facts());
      delete item(storageKeyOf(active.id)).Expiration;

      expect(await issuer.restore(active.id)).to.not.be.null;
      expect(await store.listBySubject(user('u-forever'))).to.have.length(1);
    });
  });
});
