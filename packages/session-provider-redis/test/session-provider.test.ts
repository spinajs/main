import { createHash, randomBytes } from 'crypto';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DefaultSessionIssuer, UserSession as Session, SessionExpirationProvider, decodeSessionData, encodeSessionData, storageKeyOf } from '@spinajs/authn-session';
import type { ISession } from '@spinajs/authn-session';
import type { AuthnFacts } from '@spinajs/authn/contracts';
import { DateTime, Settings } from 'luxon';
import { DI, Injectable } from '@spinajs/di';
import { RedisSessionStore } from '../src/index.js';
import type { Redis } from 'ioredis';
import { runSessionProviderConformance } from '@spinajs/authn-session/testing';
import type { IConformanceExpiration } from '@spinajs/authn-session/testing';
import { bootStore, disposeStore, leaks, rawClient, recorded } from './support.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const user = (id: string) => ({ type: 'user', id });
const SLIDING: IConformanceExpiration = { service: 'SlidingExpiration', ttl: 60 };
const ABSOLUTE: IConformanceExpiration = { service: 'AbsoluteExpiration', ttl: 60 };
const CAPPED: IConformanceExpiration = { service: 'SlidingCappedExpiration', ttl: 30, maxLifetime: 60 };
const MINUTE = 60 * 1000;

async function makeProvider(expiration: IConformanceExpiration) {
  return bootStore({ expiration });
}

const session = (over: Partial<ISession>) => new Session({ Subject: user('u-1'), State: 'active', Expiration: DateTime.now().plus({ minutes: 10 }), Data: new Map<string, unknown>(), ...over });

const stored = async (key: string) => JSON.parse((await rawClient().get(key))!);
const members = async (key: string) => (await rawClient().smembers(key)).sort();
const ids = (list: ISession[]) => list.map((s) => s.SessionId).sort();
const keyExpiresAt = async (key: string) => Date.now() + (await rawClient().pttl(key));

@Injectable(SessionExpirationProvider)
class NeverExpiration extends SessionExpirationProvider {
  public initial(): DateTime | undefined {
    return undefined;
  }

  public renew(): DateTime | undefined {
    return undefined;
  }
}

/** Runs the next of `between` in each round of touch, after it has read the row and before its compare-and-set reaches Redis. */
function raceTouch(store: RedisSessionStore, ...between: (() => Promise<unknown>)[]): () => number {
  const client = (store as unknown as { Client: { eval: (...args: unknown[]) => Promise<unknown> } }).Client;
  const original = client.eval.bind(client);
  let calls = 0;
  client.eval = async (...args: unknown[]) => {
    await between[calls++]?.();
    return original(...args);
  };
  return () => calls;
}

const DAMAGE: [field: string, values: [label: string, value: unknown][]][] = [
  ['Data', [['text that is no JSON', '{not json'], ['a damaged tag', '{"dataType":"Map","value":[1]}'], ['JSON of another shape', '[]'], ['an empty object', {}], ['null', null], ['a number', 42], ['absent', undefined]]],
  ['State', [['another word', 'closed'], ['another case', 'Active'], ['null', null], ['absent', undefined]]],
  ['Creation', [['empty text', ''], ['text that is no date', 'x'], ['a number that reads as an ISO year', 2099], ['null', null], ['absent', undefined]]],
];

/** Replaces fields of a stored row, past the store; undefined removes one. */
const rewrite = async (id: string, fields: Record<string, unknown>) => rawClient().set(`session:${id}`, JSON.stringify({ ...(await stored(`session:${id}`)), ...fields }));

describe('redis session provider', function () {
  this.timeout(15000);

  after(async () => {
    await disposeStore();
  });

  runSessionProviderConformance(makeProvider, {
    interleave: (store, between) => raceTouch(store as RedisSessionStore, ...between),
    damage: Object.fromEntries(DAMAGE.flatMap(([field, values]) => values.map(([label, value]) => [`${label} as ${field}`, (id: string) => rewrite(id, { [field]: value })]))),
  });

  describe('RedisSessionStore regressions', () => {
    it("deleteBySubject removes only the target subject's sessions across multiple subjects", async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      await store.save(session({ SessionId: 'r-u1-a', Subject: user('1') }));
      await store.save(session({ SessionId: 'r-u1-b', Subject: user('1') }));
      await store.save(session({ SessionId: 'r-u2', Subject: user('2') }));
      await store.save(session({ SessionId: 'r-u2-imp', Subject: user('2'), Impersonator: user('1') }));

      expect(await store.deleteBySubject(user('1'))).to.equal(2);

      expect(await store.restore('r-u1-a'), 'u1 session a gone').to.be.null;
      expect(await store.restore('r-u1-b'), 'u1 session b gone').to.be.null;
      expect(await store.restore('r-u2'), 'u2 session survives').to.not.be.null;
      expect(await store.restore('r-u2-imp'), 'the impersonation u1 started survives a plain delete').to.not.be.null;
    });

    // More ids than JavaScript can spread into the arguments of one call.
    const gone = Array.from({ length: 150_000 }, (_, i) => `gone-${i}`);

    const LARGE_SETS: [set: string, revoke: (store: RedisSessionStore) => Promise<number>][] = [
      ['session:subject:user:u-large', (store) => store.deleteBySubject(user('u-large'))],
      ['session:external:ek-large', (store) => store.deleteByExternalKey('ek-large')],
    ];

    for (const [set, revoke] of LARGE_SETS) {
      it(`a revocation over ${set} ends the live session among ${gone.length} ids whose rows are gone`, async () => {
        const store = await makeProvider(SLIDING);
        await store.truncate();
        await store.save(session({ SessionId: 'r-large', Subject: user('u-large'), ExternalKey: 'ek-large' }));

        // ioredis-mock spreads its own arguments, so it cannot store this many ids in one call.
        const client = (store as unknown as { Client: { smembers: (key: string) => Promise<string[]> } }).Client;
        const smembers = client.smembers.bind(client);
        client.smembers = async (key) => [...gone, ...(await smembers(key))];

        expect(await revoke(store)).to.equal(1);
        expect(await store.restore('r-large')).to.equal(null);
      });
    }

    it('a revocation ends a large set in several transactions; after one fails, the next call ends the rest', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      await store.save(session({ SessionId: 'r-many', Subject: user('u-many') }));
      const row = (await rawClient().get('session:r-many'))!;
      const rest = Array.from({ length: 2499 }, (_, i) => `r-many-${i}`);
      await rawClient().mset(...rest.flatMap((id) => [`session:${id}`, row]));
      await rawClient().sadd('session:subject:user:u-many', ...rest);

      const client = (store as unknown as { Client: Redis }).Client;
      const multi = client.multi.bind(client);
      const deleted: number[] = [];
      client.multi = (() => {
        const transaction = multi();
        const del = transaction.del.bind(transaction) as (key: string) => unknown;
        const exec = transaction.exec.bind(transaction);
        const at = deleted.push(0) - 1;
        transaction.del = ((key: string) => {
          deleted[at]++;
          return del(key);
        }) as typeof transaction.del;
        transaction.exec = (() => (at === 1 ? Promise.reject(new Error('READONLY')) : exec())) as typeof transaction.exec;
        return transaction;
      }) as typeof client.multi;

      await expect(store.deleteBySubject(user('u-many'))).to.be.rejectedWith('READONLY');
      expect(await members('session:subject:user:u-many'), 'rows and memberships of the first transaction are gone').to.have.lengthOf(1500);
      expect(await store.deleteBySubject(user('u-many'))).to.equal(1500);

      expect(deleted).to.deep.equal([1000, 1000, 1000, 500]);
      expect(await members('session:subject:user:u-many')).to.deep.equal([]);
      expect(await rawClient().keys('session:r-many*')).to.deep.equal([]);
    });

    it('listBySubject returns live sessions, keeps expired rows and removes the ids whose row is gone', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      await store.save(session({ SessionId: 'r-live', Subject: user('9') }));
      await store.save(session({ SessionId: 'r-expired', Subject: user('9') }));

      // The physical key lingers with a past Expiration while its id stays in the subject set.
      const raw = await stored('session:r-expired');
      raw.Expiration = DateTime.now().minus({ minutes: 5 }).toISO();
      await rawClient().set('session:r-expired', JSON.stringify(raw));

      expect(ids(await store.listBySubject(user('9')))).to.deep.equal(['r-live']);
      expect(await members('session:subject:user:9')).to.deep.equal(['r-expired', 'r-live']);

      await rawClient().del('session:r-expired');
      expect(ids(await store.listBySubject(user('9')))).to.deep.equal(['r-live']);
      expect(await members('session:subject:user:9')).to.deep.equal(['r-live']);
    });

    it('save removes ids whose rows Redis has dropped from the sets it writes to, and keeps the live ones', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      const login = (id: string) => store.save(session({ SessionId: id, Subject: user('u-dead'), Tenant: 'acme' }));

      await login('d-live');
      for (let i = 0; i < 5; i++) {
        await login(`d-dead-${i}`);
        await rawClient().del(`session:d-dead-${i}`);
      }
      await login('d-new');
      expect(await members('session:subject:user:u-dead')).to.deep.equal(['d-live', 'd-new']);
      expect(await members('session:tenant:acme')).to.deep.equal(['d-live', 'd-new']);

      await rawClient().del('session:d-new');
      await login('d-new');
      expect(await members('session:tenant:acme'), 'an id saved again keeps its memberships').to.deep.equal(['d-live', 'd-new']);
      expect(await store.deleteByTenant('acme')).to.equal(2);
    });

    it('a set does not grow with every session that ended by expiry', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      for (let i = 0; i < 300; i++) {
        await store.save(session({ SessionId: `g-${i}`, Subject: user('u-grow') }));
        await rawClient().del(`session:g-${i}`);
      }
      expect((await members('session:subject:user:u-grow')).length).to.be.lessThan(20);
    });

    it('save persists an already-set Expiration verbatim', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      const fixed = DateTime.fromISO('2031-05-06T07:08:09.000Z');
      await store.save(session({ SessionId: 'r-verbatim', Subject: user('3'), Expiration: fixed }));
      const restored = await store.restore('r-verbatim');

      expect(restored).to.not.be.null;
      expect(restored!.Expiration!.toMillis()).to.equal(fixed.toMillis());
    });

    it('restore returns null for an expired session even if the mock kept the key', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      await store.save(session({ SessionId: 'r-ghost', Subject: user('4'), Expiration: DateTime.now().plus({ hours: 1 }) }));

      // Flip the stored Expiration to the past without a Redis TTL.
      const client = rawClient();
      const raw = await stored('session:r-ghost');
      raw.Expiration = DateTime.now().minus({ hours: 1 }).toISO();
      await client.set('session:r-ghost', JSON.stringify(raw));

      expect(await client.get('session:r-ghost'), 'mock still holds the key').to.not.be.null;
      expect(await store.restore('r-ghost'), 'expired session reads as absent').to.be.null;
    });

    it('an Expiration that is present but not an ISO instant counts as passed; only an absent one means never', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      const unreadable: [string, unknown][] = [
        ['empty text', ''],
        ['null', null],
        ['zero', 0],
        ['false', false],
        ['a number that reads as an ISO year', 2099],
        ['blank text', '   '],
        ['text that is no date', 'Invalid DateTime'],
        ['an object', {}],
      ];

      for (const [label, value] of [['absent', undefined], ...unreadable] as [string, unknown][]) {
        const id = `r-unreadable-${label.replace(/\W+/g, '-')}`;
        await store.save(session({ SessionId: id, Subject: user('u-42') }));
        const raw = await stored(`session:${id}`);
        raw.Expiration = value;
        await rawClient().set(`session:${id}`, JSON.stringify(raw));

        const restored = await store.restore(id);
        if (value === undefined) {
          expect(restored, label).to.not.be.null;
          expect(restored!.Expiration, label).to.equal(undefined);
        } else {
          expect(restored, label).to.equal(null);
          expect(await rawClient().exists(`session:${id}`), `${label}: the row stays`).to.equal(1);
        }
      }

      const id = 'r-unreadable-listed';
      await store.save(session({ SessionId: id, Subject: user('u-42') }));
      const raw = await stored(`session:${id}`);
      raw.Expiration = '';
      await rawClient().set(`session:${id}`, JSON.stringify(raw));
      expect(ids(await store.listBySubject(user('u-42')))).to.deep.equal(['r-unreadable-absent']);
    });

    it('an unreadable Expiration is logged once per read, naming the subject and never the session id', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      const id = 'r-warn-bearer-key';
      await store.save(session({ SessionId: id, Subject: user('u-42') }));
      const raw = await stored(`session:${id}`);
      raw.Expiration = '';
      await rawClient().set(`session:${id}`, JSON.stringify(raw));

      const [restored, lines] = await recorded(() => store.restore(id));

      expect(restored).to.equal(null);
      expect(lines).to.have.length(1);
      expect(lines[0]).to.match(/^WARN /);
      expect(lines[0]).to.contain('user:u-42');
      expect(lines[0]).to.not.contain(id);
    });

    /** An impersonated session from IdP session ek-1 in tenant acme, with one stored field rewritten (undefined drops it). */
    async function savedWith(store: RedisSessionStore, id: string, field: string, value: unknown) {
      await store.save(session({ SessionId: id, Subject: user('u-42'), Impersonator: user('admin'), ExternalKey: 'ek-1', Tenant: 'acme' }));
      const raw = await stored(`session:${id}`);
      raw[field] = value;
      await rawClient().set(`session:${id}`, JSON.stringify(raw));
    }

    const REVOCATIONS: [field: string, readable: unknown, revoke: (store: RedisSessionStore) => Promise<number>, unreadable: [string, unknown][]][] = [
      [
        'Impersonator',
        'user:admin',
        (store) => store.deleteBySubject(user('admin'), { includeImpersonations: true }),
        [['empty text', ''], ['zero', 0], ['false', false], ['an object', {}], ['an array', []], ['a number', 42], ['text without a type', 'admin'], ['an empty type', ':admin'], ['an empty id', 'user:'], ['a type with a bare %', 'user%x:admin']],
      ],
      ['ExternalKey', 'ek-1', (store) => store.deleteByExternalKey('ek-1'), [['zero', 0], ['false', false], ['an object', {}], ['an array', []], ['a number', 42]]],
      ['Tenant', 'acme', (store) => store.deleteByTenant('acme'), [['zero', 0], ['false', false], ['an object', {}], ['an array', []], ['a number', 42]]],
    ];

    for (const [field, readable, revoke, unreadable] of REVOCATIONS) {
      it(`a present but unreadable ${field} ends the session, so the revocation that looks for it cannot leave it live`, async () => {
        const store = await makeProvider(SLIDING);
        await store.truncate();

        for (const [label, value] of [['readable', readable], ['absent', undefined], ['null', null], ...unreadable] as [string, unknown][]) {
          const none = value === undefined || value === null;
          const id = `r-${field}-${label.replace(/\W+/g, '-')}`;
          await savedWith(store, id, field, value);

          expect(await revoke(store), `${label}: revoked and counted`).to.equal(value === readable ? 1 : 0);
          const restored = await store.restore(id);
          if (none) {
            expect(restored, `${label}: untouched by the revocation`).to.not.be.null;
          } else {
            expect(restored, label).to.equal(null);
            expect(await rawClient().exists(`session:${id}`), `${label}: only a revocation that finds the row deletes it`).to.equal(value === readable ? 0 : 1);
          }

          const listed = `${id}-listed`;
          await savedWith(store, listed, field, value);
          expect(ids(await store.listBySubject(user('u-42'))).includes(listed), `${label}: listed`).to.equal(value === readable || none);
          await store.delete(listed);
        }
      });
    }

    it('a Subject whose type has a bare % (principalKey never writes one) is no owner; its escaped form still reads', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      const owner = { type: 'user%x', id: 'admin' };
      await store.save(session({ SessionId: 'r-sx60-escaped', Subject: owner }));
      await store.save(session({ SessionId: 'r-sx60-bare', Subject: owner }));
      const raw = await stored('session:r-sx60-bare');
      expect(raw.Subject, 'the form principalKey writes').to.equal('user%25x:admin');
      raw.Subject = 'user%x:admin';
      await rawClient().set('session:r-sx60-bare', JSON.stringify(raw));

      expect(await store.restore('r-sx60-bare'), 'read as a live session its own revocation cannot match').to.equal(null);
      expect((await store.restore('r-sx60-escaped'))?.Subject).to.deep.equal(owner);
      expect(await store.deleteBySubject(owner)).to.equal(1);
    });

    // Only a write outside the store leaves a member whose row names someone else: save moves memberships in the same MULTI.
    const FOREIGN: [field: string, value: string, revoke: (store: RedisSessionStore) => Promise<number>][] = [
      ['Subject', 'user:u-other', (store) => store.deleteBySubject(user('u-42'))],
      ['Impersonator', 'user:other', (store) => store.deleteBySubject(user('admin'), { includeImpersonations: true })],
      ['ExternalKey', 'ek-2', (store) => store.deleteByExternalKey('ek-1')],
    ];

    for (const [field, value, revoke] of FOREIGN) {
      it(`a revocation that meets a member whose row names another ${field} deletes that row without counting it`, async () => {
        const store = await makeProvider(SLIDING);
        await store.truncate();
        await savedWith(store, 'r-foreign', field, value);
        await store.save(session({ SessionId: 'r-bystander', Subject: user('u-7') }));

        expect(await revoke(store), 'counted').to.equal(0);
        expect(await rawClient().exists('session:r-foreign'), 'deleted').to.equal(0);
        expect(await store.restore('r-foreign')).to.equal(null);
        expect(await members('session:subject:user:u-42'), 'its own memberships removed').to.deep.equal([]);
        expect(await store.restore('r-bystander'), 'another session untouched').to.not.equal(null);
      });
    }

    it('a listing that meets a member whose row names another Impersonator deletes that row and does not list it', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      await savedWith(store, 'r-foreign', 'Impersonator', 'user:other');

      expect(await store.listBySubject(user('admin'), { includeImpersonations: true })).to.deep.equal([]);
      expect(await rawClient().exists('session:r-foreign')).to.equal(0);
      expect(await members('session:impersonator:user:admin')).to.deep.equal([]);
    });

    it('an unreadable Impersonator or ExternalKey is logged once per read, naming the subject and the field and never the session id', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      for (const field of ['Impersonator', 'ExternalKey']) {
        const id = `r-warn-${field}-bearer-key`;
        await savedWith(store, id, field, 0);
        const [restored, lines] = await recorded(() => store.restore(id));

        expect(restored, field).to.equal(null);
        expect(lines, field).to.have.length(1);
        expect(lines[0]).to.match(/^WARN /);
        expect(lines[0]).to.contain('user:u-42').and.to.contain(field).and.to.not.contain(id);
      }
    });
  });

  describe('3.0 key layout', () => {
    it('SR-06 save stores Subject, Impersonator and State in the value and indexes the subject and impersonator sets', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      await store.save(session({ SessionId: 'k-imp', Subject: user('victim'), Impersonator: user('admin') }));

      const raw = await stored('session:k-imp');
      expect(raw.Subject).to.equal('user:victim');
      expect(raw.Impersonator).to.equal('user:admin');
      expect(raw.State).to.equal('active');
      expect(await members('session:subject:user:victim')).to.deep.equal(['k-imp']);
      expect(await members('session:impersonator:user:admin')).to.deep.equal(['k-imp']);
      expect(await rawClient().pttl('session:k-imp'), 'the key expires with the session').to.be.greaterThan(0);
    });

    it('set keys escape the principal type like principalKey', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      const odd = { type: 'a:b%', id: 'x:y' };
      await store.save(session({ SessionId: 'k-odd', Subject: odd }));

      expect(await members('session:subject:a%3Ab%25:x:y')).to.deep.equal(['k-odd']);
      expect({ ...(await store.restore('k-odd'))!.Subject }).to.deep.equal(odd);
      expect(ids(await store.listBySubject(odd))).to.deep.equal(['k-odd']);
    });

    it('save moves the id to the new sets when a row changes Subject or Impersonator', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      await store.save(session({ SessionId: 'k-move', Subject: user('a'), Impersonator: user('admin') }));
      await store.save(session({ SessionId: 'k-move', Subject: user('b') }));

      expect(await members('session:subject:user:a')).to.deep.equal([]);
      expect(await members('session:impersonator:user:admin')).to.deep.equal([]);
      expect(await members('session:subject:user:b')).to.deep.equal(['k-move']);
      expect(await store.deleteBySubject(user('admin'), { includeImpersonations: true })).to.equal(0);
      expect(await store.restore('k-move')).to.not.be.null;
    });

    it('delete removes the key and its set memberships', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      await store.save(session({ SessionId: 'k-del', Subject: user('victim'), Impersonator: user('admin') }));
      await store.delete('k-del');

      expect(await rawClient().exists('session:k-del')).to.equal(0);
      expect(await members('session:subject:user:victim')).to.deep.equal([]);
      expect(await members('session:impersonator:user:admin')).to.deep.equal([]);
    });

    it('SR-session revocation: deleteBySubject also ends a row saved for the subject while it runs (rotation racing a ban)', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      await store.save(session({ SessionId: 'k-old', Subject: user('banned') }));

      const client = (store as unknown as { Client: { smembers: (key: string) => Promise<string[]> } }).Client;
      const original = client.smembers.bind(client);
      let calls = 0;
      client.smembers = async (key: string) => {
        const result = await original(key);
        if (calls++ === 0) {
          const raw = await stored('session:k-old');
          await rawClient().set('session:k-rotated', JSON.stringify(raw));
          await rawClient().sadd('session:subject:user:banned', 'k-rotated');
        }
        return result;
      };

      expect(await store.deleteBySubject(user('banned'))).to.equal(2);
      expect(await rawClient().exists('session:k-rotated')).to.equal(0);
    });

    // SX-REDIS-FOREIGN-MEMBER-Q1 = delete: the store cannot tell a rewritten row from a membership added outside it.
    it("a set member pointing at another subject's session is neither listed nor counted, the session is deleted, and the member is pruned", async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      await store.save(session({ SessionId: 'k-other', Subject: user('other') }));
      await rawClient().sadd('session:subject:user:me', 'k-other', 'k-gone');

      expect(await store.listBySubject(user('me'))).to.deep.equal([]);
      expect(await store.restore('k-other'), 'deleted by the listing').to.equal(null);

      await store.save(session({ SessionId: 'k-other', Subject: user('other') }));
      await rawClient().sadd('session:subject:user:me', 'k-other');
      expect(await store.deleteBySubject(user('me'))).to.equal(0);
      expect(await store.restore('k-other'), 'deleted by the revocation').to.equal(null);
      expect(await members('session:subject:user:me')).to.deep.equal([]);
      expect(await members('session:subject:user:other')).to.deep.equal([]);
    });

    it('honours the connection keyPrefix in every command and in the sets', async () => {
      const store = await bootStore({ expiration: SLIDING, redis: { keyPrefix: 'app:' } });
      await store.truncate();
      const client = rawClient();
      await client.set('session:foreign', 'not ours');

      await store.save(session({ SessionId: 'k-pre', Subject: user('p'), Impersonator: user('admin'), Expiration: DateTime.now().plus({ seconds: 30 }) }));
      expect(await client.exists('app:session:k-pre')).to.equal(1);
      expect(await members('app:session:subject:user:p')).to.deep.equal(['k-pre']);

      const restored = (await store.restore('k-pre'))!;
      expect(await store.touch(restored)).to.be.true;
      expect(ids(await store.listBySubject(user('admin'), { includeImpersonations: true }))).to.deep.equal(['k-pre']);

      await store.save(session({ SessionId: 'k-pre-b', Subject: user('p') }));
      expect(await store.deleteBySubject(user('p'))).to.equal(2);

      await store.save(session({ SessionId: 'k-pre-2', Subject: user('p') }));
      await store.truncate();
      expect(await client.exists('app:session:k-pre-2')).to.equal(0);
      expect(await client.get('session:foreign'), 'truncate stays inside the prefix').to.equal('not ours');
      await client.del('session:foreign');
    });
  });

  describe('touch (update-only compare-and-set)', () => {
    it('SR-07 touch with an active view never extends a row stored as pending', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      const fixed = DateTime.now().plus({ minutes: 5 });
      await store.save(session({ SessionId: 't-pending', State: 'pending', Expiration: fixed }));

      const forged = session({ SessionId: 't-pending', State: 'active', Expiration: fixed });
      forged.Data.set('authn:facts', 'forged');
      expect(await store.touch(forged)).to.be.false;

      const after = (await store.restore('t-pending'))!;
      expect(after.State).to.equal('pending');
      expect(after.Expiration!.toMillis()).to.equal(fixed.toMillis());
      expect(after.Data.has('authn:facts'), 'nothing of the forged view is written').to.be.false;
    });

    it('touch renews the Redis TTL with the Expiration', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      await store.save(session({ SessionId: 't-ttl', Expiration: DateTime.now().plus({ seconds: 30 }) }));
      expect(await store.touch((await store.restore('t-ttl'))!)).to.be.true;

      expect(await rawClient().pttl('session:t-ttl')).to.be.greaterThan(59 * 60 * 1000);
    });

    it('SR-session idle timeout: touch never extends a row whose Expiration passed while Redis still holds the key', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      await store.save(session({ SessionId: 't-lapsed', Expiration: DateTime.now().plus({ hours: 1 }) }));
      const restored = (await store.restore('t-lapsed'))!;
      const raw = await stored('session:t-lapsed');
      raw.Expiration = DateTime.now().minus({ seconds: 1 }).toISO();
      await rawClient().set('session:t-lapsed', JSON.stringify(raw));

      expect(await store.touch(restored)).to.be.false;
      expect(await store.restore('t-lapsed')).to.be.null;
    });

    it('SR-session revocation: touch never re-creates a row deleted between its read and its write', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      await store.save(session({ SessionId: 't-race-del', Expiration: DateTime.now().plus({ seconds: 30 }) }));
      const restored = (await store.restore('t-race-del'))!;
      raceTouch(store, () => rawClient().del('session:t-race-del'));

      expect(await store.touch(restored)).to.be.false;
      expect(await rawClient().exists('session:t-race-del'), 'a logout between read and write stays in force').to.equal(0);
    });

    it('SR-07 touch never extends a row that turned pending between its read and its write', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      const fixed = DateTime.now().plus({ seconds: 30 });
      await store.save(session({ SessionId: 't-race-state', Expiration: fixed }));
      const restored = (await store.restore('t-race-state'))!;
      raceTouch(store, async () => {
        const raw = await stored('session:t-race-state');
        raw.State = 'pending';
        await rawClient().set('session:t-race-state', JSON.stringify(raw));
      });

      expect(await store.touch(restored)).to.be.false;
      expect((await store.restore('t-race-state'))!.Expiration!.toMillis()).to.equal(fixed.toMillis());
    });

    it('touch retries over a concurrent write of the same row and lands its own Data', async () => {
      const store = await makeProvider(ABSOLUTE);
      await store.truncate();

      await store.save(session({ SessionId: 't-race-data' }));
      const restored = (await store.restore('t-race-data'))!;
      restored.Data.set('ActiveRole', 'editor');
      const calls = raceTouch(store, async () => {
        const raw = await stored('session:t-race-data');
        raw.Data = encodeSessionData(new Map<string, unknown>([['Ip', '203.0.113.9']]));
        await rawClient().set('session:t-race-data', JSON.stringify(raw));
      });

      expect(await store.touch(restored)).to.be.false;
      expect(calls(), 'the first compare-and-set lost and was retried').to.equal(2);
      expect((await store.restore('t-race-data'))!.Data.get('ActiveRole')).to.equal('editor');
    });

    it('a pending touch without Expiration keeps the stored expiration', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      const fixed = DateTime.now().plus({ minutes: 5 });
      await store.save(session({ SessionId: 't-pending-bare', State: 'pending', Expiration: fixed }));

      const view = session({ SessionId: 't-pending-bare', State: 'pending', Expiration: undefined });
      view.Data.set('Ip', '203.0.113.7');
      expect(await store.touch(view)).to.be.false;

      const after = (await store.restore('t-pending-bare'))!;
      expect(after.Expiration, 'an absent expiration would mean the pending session never expires').to.not.be.undefined;
      expect(after.Expiration!.toMillis()).to.equal(fixed.toMillis());
      expect(after.Data.get('Ip')).to.equal('203.0.113.7');
      expect(await keyExpiresAt('session:t-pending-bare')).to.be.closeTo(fixed.toMillis(), 1000);
    });

    it('a pending touch with a later Expiration keeps the stored expiration', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      const fixed = DateTime.now().plus({ minutes: 5 });
      await store.save(session({ SessionId: 't-pending-later', State: 'pending', Expiration: fixed }));

      expect(await store.touch(session({ SessionId: 't-pending-later', State: 'pending', Expiration: fixed.plus({ minutes: 2 }) }))).to.be.false;

      expect((await store.restore('t-pending-later'))!.Expiration!.toMillis()).to.equal(fixed.toMillis());
      expect(await keyExpiresAt('session:t-pending-later'), 'the key keeps its PEXPIREAT').to.be.closeTo(fixed.toMillis(), 1000);
    });

    it('PTTL stays positive after the pending touch', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      await store.save(session({ SessionId: 't-pending-pttl', State: 'pending', Expiration: DateTime.now().plus({ minutes: 5 }) }));
      await store.touch(session({ SessionId: 't-pending-pttl', State: 'pending', Expiration: undefined }));

      expect(await rawClient().pttl('session:t-pending-pttl'), '-1 would mean the key never expires').to.be.within(1, 5 * 60 * 1000);
    });

    it('a pending touch keeps the expiration stored when its compare-and-set lands, not the one it first read', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      await store.save(session({ SessionId: 't-pending-race', State: 'pending', Expiration: DateTime.now().plus({ minutes: 5 }) }));
      const shorter = DateTime.now().plus({ minutes: 1 });
      const calls = raceTouch(store, () => store.save(session({ SessionId: 't-pending-race', State: 'pending', Expiration: shorter })));

      expect(await store.touch(session({ SessionId: 't-pending-race', State: 'pending', Expiration: undefined }))).to.be.false;
      expect(calls(), 'the first compare-and-set lost and was retried').to.equal(2);
      expect((await store.restore('t-pending-race'))!.Expiration!.toMillis()).to.equal(shorter.toMillis());
      expect(await keyExpiresAt('session:t-pending-race')).to.be.closeTo(shorter.toMillis(), 1000);
    });

    it('an active touch still moves the expiration to the renewed instant', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();

      await store.save(session({ SessionId: 't-active-later', Expiration: DateTime.now().plus({ minutes: 5 }) }));
      const renewed = DateTime.now().plus({ minutes: 60 });
      expect(await store.touch(session({ SessionId: 't-active-later', Expiration: DateTime.now().plus({ minutes: 7 }) }))).to.be.true;

      expect((await store.restore('t-active-later'))!.Expiration!.toMillis()).to.be.closeTo(renewed.toMillis(), 5000);
      expect(await keyExpiresAt('session:t-active-later')).to.be.closeTo(renewed.toMillis(), 5000);
    });

    it('touch of an active session a never-expiring strategy renews removes its expiry', async () => {
      const store = await bootStore({ expiration: { service: NeverExpiration.name } });
      await store.truncate();

      await store.save(session({ SessionId: 't-active-never', Expiration: DateTime.now().plus({ minutes: 5 }) }));
      expect(await store.touch(session({ SessionId: 't-active-never', Expiration: DateTime.now().plus({ minutes: 5 }) }))).to.be.true;

      expect((await store.restore('t-active-never'))!.Expiration).to.be.undefined;
      expect(await rawClient().pttl('session:t-active-never')).to.equal(-1);
    });
  });

  describe('touch renews the stored row (the view supplies only Data)', () => {
    let t0: number;
    const clock = (minutes: number) => {
      Settings.now = () => t0 + minutes * MINUTE;
    };

    beforeEach(() => {
      t0 = Date.now();
      clock(0);
    });

    afterEach(() => {
      Settings.now = () => Date.now();
    });

    /** Saves at T0 under the strategy's initial expiration and returns the restored row. */
    async function saved(store: RedisSessionStore, id: string): Promise<ISession> {
      await store.truncate();
      await store.save(session({ SessionId: id, Expiration: undefined }));
      return (await store.restore(id))!;
    }

    const expectEnd = async (store: RedisSessionStore, id: string, minutes: number) => {
      expect((await store.restore(id))!.Expiration!.toMillis(), 'the stored Expiration').to.equal(t0 + minutes * MINUTE);
      expect(await keyExpiresAt(`session:${id}`), 'the PEXPIREAT of the key').to.be.closeTo(t0 + minutes * MINUTE, 1000);
    };

    it('absolute: a view with a later Expiration does not extend the session', async () => {
      const store = await makeProvider(ABSOLUTE);
      const restored = await saved(store, 'v-abs-later');
      const view = new Session({ ...restored, Expiration: restored.Expiration!.plus({ minutes: 7 }) });
      view.Data.set('ActiveRole', 'editor');

      expect(await store.touch(view)).to.be.false;

      await expectEnd(store, 'v-abs-later', 60);
      expect((await store.restore('v-abs-later'))!.Data.get('ActiveRole'), 'the view still supplies Data').to.equal('editor');
      clock(61);
      expect(await store.restore('v-abs-later')).to.be.null;
    });

    it('absolute: a view with Creation and Expiration +2 h does not extend the session', async () => {
      const store = await makeProvider(ABSOLUTE);
      const restored = await saved(store, 'v-abs-moved');
      const view = new Session({ ...restored, Creation: restored.Creation.plus({ hours: 2 }), Expiration: restored.Expiration!.plus({ hours: 2 }) });

      expect(await store.touch(view)).to.be.false;

      await expectEnd(store, 'v-abs-moved', 60);
      clock(61);
      expect(await store.restore('v-abs-moved')).to.be.null;
    });

    it('capped: a view with Creation +2 h does not move the cap', async () => {
      const store = await makeProvider(CAPPED);
      await saved(store, 'v-capped');

      for (const minutes of [20, 45]) {
        clock(minutes);
        const restored = (await store.restore('v-capped'))!;
        expect(await store.touch(new Session({ ...restored, Creation: restored.Creation.plus({ hours: 2 }) }))).to.be.true;
      }

      await expectEnd(store, 'v-capped', 60);
      clock(61);
      expect(await store.restore('v-capped')).to.be.null;
    });

    it('absolute: a view with an earlier Expiration does not shorten the session', async () => {
      const store = await makeProvider(ABSOLUTE);
      const restored = await saved(store, 'v-abs-earlier');

      expect(await store.touch(new Session({ ...restored, Expiration: restored.Expiration!.minus({ minutes: 30 }) }))).to.be.false;

      await expectEnd(store, 'v-abs-earlier', 60);
    });

    it('sliding still renews to now + ttl and returns true', async () => {
      const store = await makeProvider(SLIDING);
      const restored = await saved(store, 'v-sliding');
      clock(20);

      const view = new Session({ ...restored, Expiration: restored.Expiration!.minus({ minutes: 30 }) });
      expect(await store.touch(view)).to.be.true;

      await expectEnd(store, 'v-sliding', 80);
      expect(view.Expiration!.toMillis(), 'the view carries the written instant').to.equal(t0 + 80 * MINUTE);
    });

    it('touch of a row whose stored Creation is not a valid instant returns false and writes nothing', async () => {
      for (const expiration of [SLIDING, ABSOLUTE, CAPPED]) {
        clock(0);
        const store = await makeProvider(expiration);
        const restored = await saved(store, 'v-bad-creation');
        const raw = await stored('session:v-bad-creation');
        raw.Creation = 'not a date';
        await rawClient().set('session:v-bad-creation', JSON.stringify(raw));
        await rawClient().pexpireat('session:v-bad-creation', restored.Expiration!.toMillis());
        const before = await rawClient().get('session:v-bad-creation');

        clock(20);
        const view = new Session({ ...restored });
        view.Data.set('ActiveRole', 'editor');
        expect(await store.touch(view), `${expiration.service}: touch`).to.be.false;

        expect(await rawClient().get('session:v-bad-creation'), `${expiration.service}: the stored value`).to.equal(before);
        expect(await keyExpiresAt('session:v-bad-creation'), `${expiration.service}: the PEXPIREAT of the key`).to.be.closeTo(restored.Expiration!.toMillis(), 1000);
        expect(view.Expiration!.toMillis(), `${expiration.service}: the view keeps its Expiration`).to.equal(restored.Expiration!.toMillis());
      }
    });

    it('a stored Creation that is not ISO text is refused', async () => {
      for (const value of ['', 2099, 0, null]) {
        clock(0);
        const store = await makeProvider(SLIDING);
        const restored = await saved(store, 'v-bad-creation-kind');
        const raw = await stored('session:v-bad-creation-kind');
        raw.Creation = value;
        await rawClient().set('session:v-bad-creation-kind', JSON.stringify(raw));
        const before = await rawClient().get('session:v-bad-creation-kind');
        clock(20);
        expect(await store.touch(new Session({ ...restored })), `${String(value)}: touch`).to.be.false;
        expect(await rawClient().get('session:v-bad-creation-kind'), `${String(value)}: the stored value`).to.equal(before);
      }
    });

    it('a touch that loses to a delete returns false and leaves the view as passed in', async () => {
      const store = await makeProvider(SLIDING);
      const restored = await saved(store, 'v-race-delete');
      const before = restored.Expiration!.toMillis();
      clock(20);
      raceTouch(store, () => store.delete('v-race-delete'));

      expect(await store.touch(restored)).to.be.false;
      expect(restored.Expiration!.toMillis(), 'the view keeps its Expiration').to.equal(before);
      expect(await rawClient().get('session:v-race-delete')).to.equal(null);
    });

    it('a retried touch renews from the row a concurrent save wrote, not from the one it first read', async () => {
      const store = await makeProvider(ABSOLUTE);
      const restored = await saved(store, 'v-race-save');
      const calls = raceTouch(store, () => store.save(session({ SessionId: 'v-race-save', Creation: restored.Creation, Expiration: restored.Expiration!.plus({ minutes: 30 }) })));

      expect(await store.touch(restored)).to.be.false;

      expect(calls(), 'the first compare-and-set lost and was retried').to.equal(2);
      await expectEnd(store, 'v-race-save', 90);
    });
  });

  describe('touch of one entry (the stored row supplies the others)', () => {
    const facts = (): AuthnFacts => ({ method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date() });

    /** An issued session, `raw` id for the issuer and `id` for the store, with `theme` in its Data. */
    async function issued() {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      const issuer = await DI.resolve(DefaultSessionIssuer);
      const handle = await issuer.issue(user('u-entry'), facts());
      await issuer.set(handle, 'theme', 'light');
      const id = storageKeyOf(handle.id);
      const view = (await store.restore(id))!;
      view.Data.set('language', 'pl');
      return { store, issuer, handle, id, view };
    }

    /** Another request stores one entry, past the client that raceTouch watches. */
    async function storeEntry(id: string, key: string, value: unknown): Promise<void> {
      const row = await stored(`session:${id}`);
      row.Data = encodeSessionData(decodeSessionData(row.Data).set(key, value));
      await rawClient().set(`session:${id}`, JSON.stringify(row));
    }

    it('an entry stored between the read and the write stays, and the entry of the view is written in a second round', async () => {
      const { store, id, view } = await issued();
      const calls = raceTouch(store, () => storeEntry(id, 'theme', 'dark'));

      await store.touch(view, 'language');

      expect(calls()).to.equal(2);
      const after = (await store.restore(id))!;
      expect(after.Data.get('theme')).to.equal('dark');
      expect(after.Data.get('language')).to.equal('pl');
    });

    it('touch ends after one write when another request stored the same entry meanwhile', async () => {
      const { store, id, view } = await issued();
      const calls = raceTouch(store, () => storeEntry(id, 'language', 'de'));
      const before = view.Expiration!.toMillis();

      expect(await store.touch(view, 'language')).to.be.false;

      expect(calls()).to.equal(1);
      expect((await store.restore(id))!.Data.get('language')).to.equal('de');
      expect(view.Expiration!.toMillis(), 'the view keeps its Expiration').to.equal(before);
    });

    const ENDED: [string, (store: RedisSessionStore, id: string) => Promise<unknown>][] = [
      ['a delete', (store, id) => store.delete(id)],
      ['a deleteBySubject', (store) => store.deleteBySubject(user('u-entry'))],
    ];

    for (const [label, end] of ENDED) {
      it(`SR-session revocation: ${label} after a lost round stays in force, and set() throws`, async () => {
        for (const write of ['touch', 'set'] as const) {
          const { store, issuer, handle, id, view } = await issued();
          const calls = raceTouch(
            store,
            () => storeEntry(id, 'theme', 'dark'),
            () => end(store, id),
          );

          if (write === 'touch') {
            expect(await store.touch(view, 'language')).to.be.false;
          } else {
            await expect(issuer.set(handle, 'language', 'pl')).to.be.rejectedWith('Unknown or expired session');
          }

          expect(calls(), `${write}: rounds`).to.equal(2);
          expect(await rawClient().exists(`session:${id}`), `${write}: the row`).to.equal(0);
        }
      });
    }

    it('SR-07 a row that turned pending after a lost round is not written', async () => {
      const { store, id, view } = await issued();
      let pending = '';
      raceTouch(
        store,
        () => storeEntry(id, 'theme', 'dark'),
        async () => {
          pending = JSON.stringify({ ...(await stored(`session:${id}`)), State: 'pending' });
          await rawClient().set(`session:${id}`, pending);
        },
      );

      expect(await store.touch(view, 'language')).to.be.false;
      expect(await rawClient().get(`session:${id}`)).to.equal(pending);
    });

    it('touch and set() throw after ten lost rounds and store nothing', async () => {
      const { store, issuer, handle, id, view } = await issued();
      const lost = Array.from({ length: 10 }, (_, i) => () => storeEntry(id, 'theme', `theme-${i}`));

      for (const write of [() => store.touch(view, 'language'), () => issuer.set(handle, 'language', 'pl')]) {
        const calls = raceTouch(store, ...lost);
        await expect(write()).to.be.rejectedWith('10 times in a row');
        expect(calls()).to.equal(10);
      }

      const after = (await store.restore(id))!;
      expect(after.Data.get('theme')).to.equal('theme-9');
      expect(after.Data.has('language')).to.be.false;
    });

    it('30 parallel restores that renew a session and one set() all succeed, and the value stays', async () => {
      const { store, issuer, handle, id } = await issued();
      await storeEntry(id, 'authn:lastSeenAt', Date.now() - 60 * MINUTE);

      const restores = Array.from({ length: 30 }, () => issuer.restore(handle.id));
      const [restored] = await Promise.all([Promise.all(restores), issuer.set(handle, 'theme', 'dark')]);

      expect(restored.every((s) => s !== null)).to.be.true;
      const after = (await store.restore(id))!;
      expect(after.Data.get('theme')).to.equal('dark');
      expect(after.Data.get('authn:lastSeenAt'), 'the session was renewed').to.be.closeTo(Date.now(), MINUTE);
    });
  });

  describe('damaged rows', () => {
    /** Saves a session and rewrites one field of its row; answers the stored text. */
    async function damaged(store: RedisSessionStore, id: string, field: string, value: unknown): Promise<string> {
      await store.save(session({ SessionId: id, Subject: user('u-bad'), Expiration: DateTime.now().plus({ minutes: 5 }) }));
      await rewrite(id, { [field]: value });
      return (await rawClient().get(`session:${id}`))!;
    }

    for (const [field, values] of DAMAGE) {
      it(`a row whose ${field} cannot be read is a session that ended, for restore, a listing, touch and a revocation`, async () => {
        for (const expiration of [SLIDING, CAPPED]) {
          const store = await makeProvider(expiration);
          await store.truncate();
          for (const [label, value] of values) {
            const text = await damaged(store, 'bad', field, value);
            expect(await store.restore('bad'), `${label}: restore`).to.equal(null);
            expect(await store.listBySubject(user('u-bad')), `${label}: listed`).to.deep.equal([]);
            const view = session({ SessionId: 'bad', Subject: user('u-bad'), Data: new Map<string, unknown>([['theme', 'dark']]) });
            for (const only of [undefined, 'theme']) {
              expect(await store.touch(view, only), `${label}: touch`).to.equal(false);
            }
            expect(await rawClient().get('session:bad'), `${label}: the row stays as it is`).to.equal(text);
            expect(await members('session:subject:user:u-bad'), `${label}: its membership stays`).to.deep.equal(['bad']);

            expect(await store.deleteBySubject(user('u-bad')), `${label}: a session that ended is not counted`).to.equal(0);
            expect(await rawClient().exists('session:bad'), `${label}: revoked`).to.equal(0);
            expect(await members('session:subject:user:u-bad'), `${label}: with its membership`).to.deep.equal([]);
          }
        }
      });
    }

    it('a row without a readable owner stays in the sets it is in, for a listing and for a revocation, which ends the other sessions', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      await store.save(session({ SessionId: 'good', Subject: user('u-bad') }));
      await damaged(store, 'bad', 'Data', '{not json');
      await damaged(store, 'no-owner', 'Subject', 0);
      await damaged(store, 'no-json', 'Data', '');
      await rawClient().set('session:no-json', 'x');

      expect(ids(await store.listBySubject(user('u-bad')))).to.deep.equal(['good']);
      expect(await members('session:subject:user:u-bad')).to.deep.equal(['bad', 'good', 'no-json', 'no-owner']);

      expect(await store.deleteBySubject(user('u-bad'))).to.equal(1);
      expect(await rawClient().exists('session:good', 'session:bad')).to.equal(0);
      expect(await members('session:subject:user:u-bad'), 'a process that can read them finds them here').to.deep.equal(['no-json', 'no-owner']);
    });

    it('a row that becomes readable again is a live session, and a revocation by its Impersonator still finds it', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      await store.save(session({ SessionId: 'back', Subject: user('u-bad'), Impersonator: user('admin') }));
      const text = (await rawClient().get('session:back'))!;
      await rawClient().set('session:back', JSON.stringify({ ...JSON.parse(text), Impersonator: 42 }));

      expect(await store.restore('back')).to.equal(null);
      expect(await store.listBySubject(user('admin'), { includeImpersonations: true })).to.deep.equal([]);
      expect(await store.deleteBySubject(user('admin'), { includeImpersonations: true })).to.equal(0);

      await rawClient().set('session:back', text);
      expect(await store.restore('back')).to.not.equal(null);
      expect(await store.deleteBySubject(user('admin'), { includeImpersonations: true })).to.equal(1);
    });

    it('SR-07 touch refuses a row whose State is absent or another word, without a write', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      const calls = raceTouch(store);
      for (const state of [undefined, null, '', 'Active', 'closed']) {
        const text = await damaged(store, 'bad', 'State', state);
        for (const view of ['active', 'pending'] as const) {
          expect(await store.touch(session({ SessionId: 'bad', Subject: user('u-bad'), State: view })), `${String(state)} as ${view}`).to.equal(false);
        }
        expect(await rawClient().get('session:bad')).to.equal(text);
      }
      expect(calls()).to.equal(0);
    });
  });

  describe('a value stored without Expiration', () => {
    const facts = (): AuthnFacts => ({ method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date() });

    /** As code before the store fixes or a hand edit left it: no Expiration in the JSON and no TTL on the key. */
    async function dropExpiration(sessionId: string): Promise<void> {
      const key = `session:${sessionId}`;
      const raw = await stored(key);
      delete raw.Expiration;
      await rawClient().set(key, JSON.stringify(raw));
    }

    async function boot() {
      const store = await bootStore({ expiration: ABSOLUTE, pendingTtlSeconds: 300 });
      await store.truncate();
      return { store, issuer: await DI.resolve(DefaultSessionIssuer) };
    }

    it('elevate of a pending row stored with NULL is refused', async () => {
      const { store, issuer } = await boot();
      const pd = await issuer.issue(user('u-null'), facts(), { pending: { steps: ['totp'] } });
      await dropExpiration(storageKeyOf(pd.id));

      await expect(issuer.elevate(pd, { mfa: ['totp'] }), 'one MFA code would give an aal2 session that never expires').to.be.rejected;
      expect(await issuer.restore(pd.id)).to.be.null;
      expect(await store.listBySubject(user('u-null'))).to.deep.equal([]);
    });

    it('an active row stored without Expiration stays live', async () => {
      const { store, issuer } = await boot();
      const active = await issuer.issue(user('u-forever'), facts());
      await dropExpiration(storageKeyOf(active.id));

      expect(await issuer.restore(active.id)).to.not.be.null;
      expect(await store.listBySubject(user('u-forever'))).to.have.length(1);
    });
  });

  describe('log lines and errors name the subject, never the session id or its storage key', () => {
    /** The storage key of a session id, as the issuer derives it, saved and then stored as `rewrite` gives it. */
    async function storedAs(store: RedisSessionStore, raw: string, rewrite: (value: Record<string, unknown>) => unknown): Promise<string> {
      const key = createHash('sha256').update(raw).digest('hex');
      await store.save(session({ SessionId: key, Subject: user('u-42') }));
      const value = rewrite(await stored(`session:${key}`));
      await rawClient().set(`session:${key}`, typeof value === 'string' ? value : JSON.stringify(value));
      return key;
    }

    const STORED_DATA = 'refresh-token-kept-in-the-stored-data';
    const DATA = JSON.stringify(STORED_DATA);
    const secretsOf = (raw: string, key: string) => [raw, key, STORED_DATA];
    const NO_ROW = 'not a JSON object';

    for (const [label, rewrite, named] of [
      ['a JSON number', () => '42', NO_ROW],
      ['JSON null', () => 'null', NO_ROW],
      ['not JSON', () => `x${STORED_DATA}`, NO_ROW],
      ['JSON whose Data is not JSON', (value) => ({ ...value, Data: STORED_DATA }), 'Data'],
      // JSON.parse and the Map constructor quote these in their errors.
      ['JSON whose Data has a damaged tag', (value) => ({ ...value, Data: `{"dataType":"Map","value":[${DATA}]}` }), 'Data'],
      ['JSON whose Data has another shape', (value) => ({ ...value, Data: `[${DATA}]` }), 'Data'],
      ['JSON whose Creation is no date', (value) => ({ ...value, Creation: STORED_DATA }), 'Creation'],
      ['JSON whose Tenant is no text', (value) => ({ ...value, Tenant: [STORED_DATA] }), 'Tenant'],
    ] as [string, (value: Record<string, unknown>) => unknown, string][]) {
      it(`a stored value that is ${label} gives no session and one warning that quotes nothing of it`, async () => {
        const store = await makeProvider(SLIDING);
        await store.truncate();
        const raw = randomBytes(24).toString('hex');

        const reads: ((key: string) => Promise<unknown>)[] = [
          (key) => store.restore(key),
          (key) => store.touch(session({ SessionId: key, Subject: user('u-42') }), 'theme').then((renewed) => renewed || null),
          () => store.listBySubject(user('u-42')).then((list) => list[0] ?? null),
        ];
        for (const read of reads) {
          const key = await storedAs(store, raw, rewrite);
          const [found, lines] = await recorded(() => read(key));

          expect(found).to.equal(null);
          expect(lines).to.have.length(1);
          expect(lines[0]).to.match(/^WARN /).and.to.contain(named);
          if (named !== NO_ROW) {
            expect(lines[0]).to.contain('user:u-42');
          }
          expect(leaks(lines[0], secretsOf(raw, key)), 'runs of the session id, its storage key or the stored value').to.deep.equal([]);
        }
      });
    }
  });
});
