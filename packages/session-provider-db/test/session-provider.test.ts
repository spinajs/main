import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DbSession } from '../src/models/DbSession.js';
import { DefaultSessionIssuer, UserSession as Session, SessionExpirationProvider, encodeSessionData, decodeSessionData, storageKeyOf } from '@spinajs/authn-session';
import type { ISession } from '@spinajs/authn-session';
import type { AuthnFacts } from '@spinajs/authn/contracts';
import { DI, Injectable } from '@spinajs/di';
import { LogLevel } from '@spinajs/log';
import { DateTime, Settings } from 'luxon';
import sinon from 'sinon';
import { QueryContext } from '@spinajs/orm';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { runSessionProviderConformance } from '@spinajs/authn-session/testing';
import type { IConformanceExpiration } from '@spinajs/authn-session/testing';
import type { DbSessionStore } from '../src/index.js';
import { bootStore, disposeStore, interleave, logged, sessionConnection } from './support.js';
import type { Step } from './support.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const user = (id: string) => ({ type: 'user', id });

@Injectable(SessionExpirationProvider)
class NeverExpiration extends SessionExpirationProvider {
  public initial(): DateTime | undefined {
    return undefined;
  }

  public renew(): DateTime | undefined {
    return undefined;
  }
}

async function makeProvider(expiration: IConformanceExpiration) {
  return bootStore({ expiration });
}

async function sqlite(): Promise<SqliteOrmDriver> {
  const conn = await sessionConnection();
  if (!(conn instanceof SqliteOrmDriver)) throw new Error('the session connection is not SQLite');
  return conn;
}

describe('db session provider', function () {
  this.timeout(15000);

  after(async () => {
    await disposeStore();
  });

  runSessionProviderConformance(makeProvider, {
    interleave: (_store, between) => interleave(...between.map((step): Step => [QueryContext.Select, step])),
    damage: {
      'Data that is not JSON': (id) => DbSession.update({ Data: '{not json' }).where('SessionId', id),
      'Data of another shape': (id) => DbSession.update({ Data: '[]' }).where('SessionId', id),
      'no State': (id) => DbSession.update({ State: null }).where('SessionId', id),
      'an unknown State': (id) => DbSession.update({ State: 'closed' }).where('SessionId', id),
      'a CreatedAt that is no date': async (id) => (await sqlite()).executeOnDb('UPDATE user_sessions SET CreatedAt = ? WHERE SessionId = ?', ['not a date', id], QueryContext.Update),
    },
  });

  describe('DbSessionStore regressions', () => {
    it('reads the correctly-spelled authn.session.db.cleanupInterval config key (B2)', async () => {
      const store = await bootStore({ db: { cleanupInterval: 123_000 } });

      expect((store as any).CleanupInterval).to.equal(123_000);
    });

    it('save preserves an already-set Expiration exactly, under sliding mode (B3)', async () => {
      const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
      await store.truncate();

      const fixed = DateTime.fromISO('2031-05-06T07:08:09.000Z');
      const session = new Session({
        SessionId: 'b3-verbatim',
        Subject: user('u-3'),
        State: 'active',
        Expiration: fixed,
        Data: new Map<string, unknown>([['foo', 'bar']]),
      });

      await store.save(session);
      const restored = await store.restore('b3-verbatim');

      expect(restored).to.not.be.null;
      expect(restored!.Expiration!.toMillis()).to.equal(fixed.toMillis());
    });

    it('assigns an initial expiration only when a brand-new session has none', async () => {
      const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
      await store.truncate();

      const session = new Session({
        SessionId: 'b3-initial',
        Subject: user('u-4'),
        State: 'active',
        Expiration: undefined,
        Data: new Map<string, unknown>(),
      });

      await store.save(session);
      const restored = await store.restore('b3-initial');

      expect(restored).to.not.be.null;
      expect(restored!.Expiration, 'strategy should have scheduled an initial expiry').to.not.be.undefined;
      // sliding ttl = 60 minutes
      const diff = Math.abs(restored!.Expiration!.toMillis() - DateTime.now().plus({ minutes: 60 }).toMillis());
      expect(diff).to.be.lessThan(5000);
    });

    it('save of a stored id writes the Creation it is given', async () => {
      const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
      await store.truncate();
      const first = DateTime.now().minus({ hours: 2 }).startOf('second');
      const session = (Creation: DateTime) => new Session({ SessionId: 'creation', Subject: user('u-5'), State: 'active', Creation, Data: new Map() });

      await store.save(session(first));
      await store.save(session(first.plus({ hours: 1 })));

      expect((await store.restore('creation'))!.Creation.toMillis()).to.equal(first.plus({ hours: 1 }).toMillis());
    });

    it('save of a stored id clears the columns the session no longer has', async () => {
      const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
      await store.truncate();
      const session = (extra: Partial<ISession>) => new Session({ SessionId: 'cleared', Subject: user('u-6'), State: 'active', Data: new Map(), ...extra });

      await store.save(session({ Impersonator: user('admin'), ExternalKey: 'ek-6', Tenant: 'acme' }));
      await store.save(session({}));

      const row = await DbSession.where({ SessionId: 'cleared' }).first();
      expect([row.ImpersonatorId, row.ExternalKey, row.Tenant]).to.deep.equal([null, null, null]);
    });

    // Regression: the cleanup timer's DELETE once threw before reaching the
    // database, so expired sessions piled up forever.
    it('cleanupExpired removes expired sessions and keeps live ones', async () => {
      const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
      await store.truncate();

      await store.save(
        new Session({
          SessionId: 'expired-one',
          Subject: user('u-10'),
          State: 'active',
          Expiration: DateTime.now().minus({ hours: 1 }),
          Data: new Map<string, unknown>(),
        }),
      );

      await store.save(
        new Session({
          SessionId: 'live-one',
          Subject: user('u-11'),
          State: 'active',
          Expiration: DateTime.now().plus({ hours: 1 }),
          Data: new Map<string, unknown>(),
        }),
      );

      const removed = await store.cleanupExpired();

      expect(removed).to.equal(1);
      expect(await DbSession.where({ SessionId: 'expired-one' }).first(), 'expired session must be gone').to.not.exist;
      expect(await DbSession.where({ SessionId: 'live-one' }).first(), 'live session must survive').to.exist;
    });

    it('cleanupExpired is a no-op when nothing expired', async () => {
      const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
      await store.truncate();

      expect(await store.cleanupExpired()).to.equal(0);
    });
  });

  describe('3.0 columns', () => {
    it('stores Subject, ImpersonatorId and State in their own columns as principal keys', async () => {
      const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
      await store.truncate();

      await store.save(new Session({ SessionId: 'k-cols', Subject: user('u-1'), Impersonator: { type: 'svc:ops', id: 'a:b' }, State: 'active', Data: new Map() }));
      const row = (await DbSession.where({ SessionId: 'k-cols' }).first()) as DbSession;

      expect(row.Subject).to.equal('user:u-1');
      expect(row.ImpersonatorId).to.equal('svc%3Aops:a:b');
      expect(row.State).to.equal('active');

      const back = (await store.restore('k-cols'))!;
      expect({ ...back.Impersonator }).to.deep.equal({ type: 'svc:ops', id: 'a:b' });
    });

    it('SR-07 a session with a missing or unknown stored State signs nobody in', async () => {
      const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
      await store.truncate();

      await store.save(new Session({ SessionId: 'k-odd', Subject: user('u-1'), State: 'active', Data: new Map() }));
      for (const State of ['Active', null]) {
        await DbSession.update({ State }).where('SessionId', 'k-odd');

        expect(await store.restore('k-odd'), String(State)).to.equal(null);
        expect(await store.listBySubject(user('u-1')), String(State)).to.deep.equal([]);
      }
    });

    it('SR-07 touch with an active view never extends a row stored as pending', async () => {
      const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
      await store.truncate();

      const fixed = DateTime.now().plus({ minutes: 5 });
      await store.save(new Session({ SessionId: 'k-pending', Subject: user('u-1'), State: 'pending', Expiration: fixed, Data: new Map() }));
      const forged = new Session({ SessionId: 'k-pending', Subject: user('u-1'), State: 'active', Expiration: fixed, Data: new Map() });

      expect(await store.touch(forged)).to.be.false;
      const after = (await store.restore('k-pending'))!;
      expect(after.State).to.equal('pending');
      expect(after.Expiration!.toMillis()).to.equal(fixed.toMillis());
    });

    it('SR-07 touch of a pending view without Expiration writes its Data and keeps the stored expiration, never NULL', async () => {
      const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
      await store.truncate();

      const fixed = DateTime.now().plus({ minutes: 5 }).startOf('second');
      await store.save(new Session({ SessionId: 'k-pending-bare', Subject: user('u-1'), State: 'pending', Expiration: fixed, Data: new Map() }));

      expect(await store.touch(new Session({ SessionId: 'k-pending-bare', Subject: user('u-1'), State: 'pending', Data: new Map([['Ip', '203.0.113.7']]) }))).to.be.false;

      const [row] = (await (await sessionConnection()).select().from('user_sessions').where('SessionId', 'k-pending-bare')) as Array<{ Expiration: unknown }>;
      expect(row.Expiration, 'NULL would mean the pending session never expires').to.not.be.null;
      const after = (await store.restore('k-pending-bare'))!;
      expect(after.Expiration!.toMillis()).to.equal(fixed.toMillis());
      expect(after.Data.get('Ip')).to.equal('203.0.113.7');
    });

    it('touch of an active session a never-expiring strategy renews writes NULL over its stored expiration', async () => {
      const store = await bootStore({ expiration: { service: NeverExpiration.name } });
      await store.truncate();
      await store.save(new Session({ SessionId: 'k-active-never', Subject: user('u-1'), State: 'active', Expiration: DateTime.now().plus({ minutes: 5 }), Data: new Map() }));

      expect(await store.touch(new Session({ SessionId: 'k-active-never', Subject: user('u-1'), State: 'active', Expiration: DateTime.now().plus({ minutes: 5 }), Data: new Map() }))).to.be.true;

      const [row] = (await (await sessionConnection()).select().from('user_sessions').where('SessionId', 'k-active-never')) as Array<{ Expiration: unknown }>;
      expect(row.Expiration).to.be.null;
      expect((await store.restore('k-active-never'))!.Expiration).to.be.undefined;
    });

    it('deleteBySubject counts only live rows, and also deletes the expired ones', async () => {
      const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
      await store.truncate();

      await store.save(new Session({ SessionId: 'k-live', Subject: user('u-1'), State: 'active', Data: new Map() }));
      await store.save(new Session({ SessionId: 'k-dead', Subject: user('u-1'), State: 'active', Expiration: DateTime.now().minus({ minutes: 1 }), Data: new Map() }));

      expect(await store.deleteBySubject(user('u-1'))).to.equal(1);
      expect(await DbSession.where({ SessionId: 'k-dead' }).first()).to.not.exist;
    });

    it('one row whose Data does not decode cannot make revocation throw for everybody', async () => {
      const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
      await store.truncate();

      const conn = await sessionConnection();
      const exp = DateTime.now().plus({ minutes: 10 });
      await conn.insert().into('user_sessions').values({ SessionId: 'k-corrupt', CreatedAt: DateTime.now(), Expiration: exp, Data: '{not json', Subject: 'user:u-1', State: 'active' });
      await store.save(new Session({ SessionId: 'k-other', Subject: user('u-2'), State: 'active', Data: new Map() }));

      expect(await store.deleteBySubject(user('u-2'))).to.equal(1);
      expect(await store.deleteBySubject(user('u-1')), "the subject's own undecodable row is still revoked, and not counted").to.equal(0);
      expect(await DbSession.where({ SessionId: 'k-corrupt' }).first()).to.not.exist;
    });

    it('SR-session revocation: touch never extends a row that has already expired', async () => {
      const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
      await store.truncate();

      const past = DateTime.now().minus({ seconds: 1 });
      await store.save(new Session({ SessionId: 'k-expired', Subject: user('u-1'), State: 'active', Expiration: past, Data: new Map() }));
      const view = new Session({ SessionId: 'k-expired', Subject: user('u-1'), State: 'active', Expiration: past, Data: new Map() });

      expect(await store.touch(view)).to.be.false;
      expect(await store.restore('k-expired')).to.be.null;
    });
  });

  describe('a row whose Data does not decode', () => {
    const STORED_DATA = 'value-kept-in-the-stored-data';
    const ROWS: [string, unknown][] = [
      ['not JSON', `x${STORED_DATA}`],
      ['JSON of another shape', `["${STORED_DATA}"]`],
      ['a damaged tag', `{"dataType":"Map","value":["${STORED_DATA}"]}`],
      ['a blob', Buffer.from(encodeSessionData(new Map([['theme', STORED_DATA]])))],
    ];
    const runsOf = (secret: string) => Array.from({ length: secret.length - 7 }, (_, i) => secret.slice(i, i + 8));

    for (const [label, Data] of ROWS) {
      it(`${label}: signs nobody in, is logged once per read without its content, and is still revoked`, async () => {
        const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
        await store.truncate();
        const view = new Session({ SessionId: 'k-damaged', Subject: user('u-q'), State: 'active', Expiration: DateTime.now().plus({ minutes: 10 }), Data: new Map() });
        await store.save(view);
        await store.save(new Session({ ...view, SessionId: 'k-healthy' }));
        await (await sessionConnection()).update().in('user_sessions').update({ Data }).where('SessionId', 'k-damaged');
        const before = await DbSession.where({ SessionId: 'k-damaged' }).first();

        const READS: [() => Promise<unknown>, unknown][] = [
          [() => store.restore('k-damaged'), null],
          [() => store.touch(view, 'theme'), false],
          [async () => (await store.listBySubject(user('u-q'))).map((s) => s.SessionId), ['k-healthy']],
        ];
        for (const [read, answer] of READS) {
          const [result, entries] = await logged(read);
          expect(result).to.deep.equal(answer);
          expect(entries.map((e) => e.level)).to.deep.equal([LogLevel.Warn]);
          expect(entries[0].text).to.contain('user:u-q').and.to.contain('Data').and.to.not.contain('k-damaged');
          expect(runsOf(STORED_DATA).filter((run) => entries[0].text.includes(run))).to.deep.equal([]);
        }

        expect(await DbSession.where({ SessionId: 'k-damaged' }).first()).to.deep.equal(before);
        await store.deleteBySubject(user('u-q'));
        expect(await DbSession.all()).to.deep.equal([]);
      });
    }
  });

  it('an ordinary row with every nullable column NULL is restored, listed and renewed, and logs nothing', async () => {
    const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
    await store.truncate();
    await (await sessionConnection())
      .insert()
      .into('user_sessions')
      .values({ SessionId: 'k-null', CreatedAt: DateTime.now(), Expiration: null, Data: encodeSessionData(new Map([['theme', 'light']])), Subject: 'user:u-n', State: 'active', ImpersonatorId: null, ExternalKey: null, Tenant: null });

    const [, entries] = await logged(async () => {
      const session = (await store.restore('k-null'))!;
      expect([session.Expiration, session.Impersonator, session.ExternalKey, session.Tenant]).to.deep.equal([undefined, undefined, undefined, undefined]);
      expect((await store.listBySubject(user('u-n'))).map((s) => s.SessionId)).to.deep.equal(['k-null']);

      session.Data.set('theme', 'dark');
      expect(await store.touch(session, 'theme')).to.equal(true);
    });

    expect(entries).to.deep.equal([]);
    const renewed = (await store.restore('k-null'))!;
    expect(renewed.Data.get('theme')).to.equal('dark');
    expect(renewed.Expiration!.toMillis()).to.be.greaterThan(Date.now());
  });

  describe('an Expiration no datetime converter reads', () => {
    // The SQLite column is TEXT and keeps what an operator writes; the converter reads each of these as null.
    const UNREADABLE = ["'not a date'", "''", "'0000-00-00 00:00:00'", "'1e300'"];

    async function writeExpiration(sessionId: string, sql: string): Promise<void> {
      const db = await sqlite();
      await db.executeOnDb(`UPDATE user_sessions SET Expiration = ${sql} WHERE SessionId = ?`, [sessionId], QueryContext.Update);
      const [stored] = (await db.executeOnDb('SELECT quote(Expiration) AS v FROM user_sessions WHERE SessionId = ?', [sessionId], QueryContext.Select)) as { v: string }[];
      expect(stored.v, 'the value the test meant to store').to.equal(sql);
    }

    const save = (store: DbSessionStore, sessionId: string, subject: string, extra: Partial<ISession> = {}) =>
      store.save(new Session({ SessionId: sessionId, Subject: user(subject), State: 'active', Expiration: DateTime.now().plus({ hours: 1 }), Data: new Map(), ...extra }));

    it('treats such a session as expired, not as never expiring, and leaves the good rows alone', async () => {
      const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
      for (const value of UNREADABLE) {
        await store.truncate();
        await save(store, 'sx21-bad', 'u-21');
        await save(store, 'sx21-good', 'u-21');
        await save(store, 'sx21-never', 'u-21', { Expiration: undefined });
        await writeExpiration('sx21-never', 'NULL');
        await writeExpiration('sx21-bad', value);

        const [, entries] = await logged(async () => {
          expect(await store.restore('sx21-bad'), value).to.equal(null);
          expect(await store.restore('sx21-good'), value).to.not.equal(null);
          expect((await store.restore('sx21-never'))?.Expiration, `${value}: NULL still never expires`).to.equal(undefined);
          expect((await store.listBySubject(user('u-21'))).map((s) => s.SessionId).sort(), value).to.deep.equal(['sx21-good', 'sx21-never']);
        });

        expect(entries.some(({ level, text }) => level === LogLevel.Warn && text.includes('user:u-21')), `${value}: the warning names the subject`).to.equal(true);
        expect(entries.some(({ text }) => text.includes('sx21-bad')), `${value}: no entry ever names the session id`).to.equal(false);
      }
    });

    it('touch does not renew such a session', async () => {
      const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
      for (const value of UNREADABLE) {
        await store.truncate();
        await save(store, 'sx21-bad', 'u-21');
        const view = (await store.restore('sx21-bad'))!;
        await writeExpiration('sx21-bad', value);

        expect(await store.touch(view), value).to.equal(false);
        expect(await store.restore('sx21-bad'), `${value}: still expired`).to.equal(null);
      }
    });

    it('revoking the subject or the external key deletes such a session; the count by external key may include it, as SQL compares the text', async () => {
      const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
      await store.truncate();
      await save(store, 'sx21-bad', 'u-21');
      await save(store, 'sx21-good', 'u-21');
      await save(store, 'sx21-ext', 'u-22', { ExternalKey: 'ek-21' });
      await writeExpiration('sx21-bad', "'not a date'");
      await writeExpiration('sx21-ext', "'not a date'");

      expect(await store.deleteBySubject(user('u-21'))).to.equal(1);
      expect(await store.deleteByExternalKey('ek-21')).to.equal(1);
      expect(await DbSession.all()).to.deep.equal([]);
    });

    it('deleteByTenant deletes the expired rows of the tenant too, and no row of another tenant', async () => {
      const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
      await store.truncate();
      const row = (SessionId: string, Tenant: string, minutes: number) => new Session({ SessionId, Subject: user('u-31'), Tenant, State: 'active', Expiration: DateTime.now().plus({ minutes }), Data: new Map() });
      await store.save(row('tn-expired', 'acme', -1));
      await store.save(row('tn-live', 'acme', 5));
      await store.save(row('tn-other', 'acme2', -1));

      expect(await store.deleteByTenant('acme')).to.equal(1);
      expect((await DbSession.all()).map((r) => r.SessionId)).to.deep.equal(['tn-other']);
    });

    it('still reads a past, a future, a pre-1970 and a zone-less Expiration as datetimes', async () => {
      const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
      await store.truncate();
      const values = { past: "'2020-01-01T00:00:00.000Z'", future: "'2099-01-01T00:00:00.000Z'", pre1970: "'1969-07-20T20:17:40.000Z'", zoneless: "'2099-06-01 12:00:00'" };
      for (const [id, sql] of Object.entries(values)) {
        await save(store, id, 'u-23');
        await writeExpiration(id, sql);
      }

      const [, entries] = await logged(async () => {
        expect(await store.restore('past')).to.equal(null);
        expect(await store.restore('pre1970')).to.equal(null);
        expect((await store.restore('future'))?.Expiration?.toISO()).to.equal('2099-01-01T00:00:00.000Z');
        expect((await store.restore('zoneless'))?.Expiration?.toISO()).to.equal('2099-06-01T12:00:00.000Z');
        expect((await store.listBySubject(user('u-23'))).map((s) => s.SessionId).sort()).to.deep.equal(['future', 'zoneless']);
      });
      expect(entries, 'a readable Expiration logs nothing').to.deep.equal([]);
    });
  });

  describe('a column a revocation selects by, present but unreadable', () => {
    /** A session of u-42 impersonated by admin from IdP session ek-1 in tenant acme, one column then rewritten; returns the view read before the rewrite. */
    async function rewritten(store: DbSessionStore, sessionId: string, column: string, sql: string): Promise<ISession> {
      const view = new Session({ SessionId: sessionId, Subject: user('u-42'), Impersonator: user('admin'), ExternalKey: 'ek-1', Tenant: 'acme', State: 'active', Expiration: DateTime.now().plus({ minutes: 5 }), Data: new Map() });
      await store.save(view);
      const db = await sqlite();
      await db.executeOnDb(`UPDATE user_sessions SET ${column} = ${sql} WHERE SessionId = ?`, [sessionId], QueryContext.Update);
      const [stored] = (await db.executeOnDb(`SELECT quote(${column}) AS v FROM user_sessions WHERE SessionId = ?`, [sessionId], QueryContext.Select)) as { v: string }[];
      expect(stored.v, 'the value the test meant to store').to.equal(sql);
      return view;
    }

    const REVOCATIONS: [column: string, readable: string, revoke: (store: DbSessionStore) => Promise<number>, unreadable: string[]][] = [
      // No type, no id, no separator, digits, a blob the TEXT column keeps as it is, and a type with a '%' principalKey never writes.
      ['ImpersonatorId', "'user:admin'", (store) => store.deleteBySubject(user('admin'), { includeImpersonations: true }), ["''", "'user:'", "':admin'", "'user'", "'user/admin'", "'42'", "X'00'", "'user%x:admin'"]],
      // Any text is a key; only a blob ('ek-1' as bytes) is not.
      ['ExternalKey', "'ek-1'", (store) => store.deleteByExternalKey('ek-1'), ["X'01'", "X'656B2D31'"]],
      ['Tenant', "'acme'", (store) => store.deleteByTenant('acme'), ["X'01'", "X'61636D65'"]],
    ];

    for (const [column, readable, revoke, unreadable] of REVOCATIONS) {
      it(`an unreadable ${column} ends the session, so the revocation that looks for it cannot leave it live`, async () => {
        const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
        for (const sql of [readable, 'NULL', ...unreadable]) {
          await store.truncate();
          const view = await rewritten(store, 'sx53', column, sql);
          const expiry = view.Expiration!.toMillis();

          expect(await revoke(store), `${sql}: revoked and counted`).to.equal(sql === readable ? 1 : 0);
          if (sql === 'NULL') {
            expect(await store.restore('sx53'), 'NULL: untouched by the revocation').to.not.equal(null);
          } else {
            expect(await store.restore('sx53'), sql).to.equal(null);
          }
          expect((await store.listBySubject(user('u-42'))).length, `${sql}: listed`).to.equal(sql === 'NULL' ? 1 : 0);
          if (column === 'ImpersonatorId' && sql !== readable && sql !== 'NULL') {
            expect(await store.touch(view), `${sql}: touch`).to.equal(false);
            expect(await store.touch(new Session({ ...view, Impersonator: undefined })), `${sql}: touch as not impersonated`).to.equal(false);
            expect((await DbSession.where({ SessionId: 'sx53' }).first())?.Expiration?.toMillis(), `${sql}: not extended`).to.equal(expiry);
          }
        }
      });
    }

    for (const impersonator of [user('admin'), { type: 'svc:ops', id: 'a:b' }]) {
      it(`touch still renews a session impersonated by ${impersonator.type}:${impersonator.id}, read back from its row`, async () => {
        const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
        await store.truncate();
        const old = DateTime.now().plus({ minutes: 5 });
        await store.save(new Session({ SessionId: 'sx53-renew', Subject: user('u-42'), Impersonator: impersonator, State: 'active', Expiration: old, Data: new Map() }));

        expect(await store.touch((await store.restore('sx53-renew'))!)).to.equal(true);
        expect((await store.restore('sx53-renew'))!.Expiration!.toMillis()).to.be.greaterThan(old.toMillis());
      });
    }

    it('a Subject with an empty id is no owner: the session is not restored or listed', async () => {
      const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
      await store.truncate();
      await rewritten(store, 'sx53', 'Subject', "'user:'");

      expect(await store.restore('sx53')).to.equal(null);
      expect(await store.listBySubject(user('admin'), { includeImpersonations: true })).to.deep.equal([]);
    });

    it('a Subject whose type has a bare % (principalKey never writes one) is no owner; its escaped form still reads', async () => {
      const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
      const owner = { type: 'user%x', id: 'admin' };

      await store.truncate();
      await rewritten(store, 'sx60', 'Subject', "'user%x:admin'");
      expect(await store.restore('sx60'), 'read as a live session its own revocation cannot match').to.equal(null);

      await store.truncate();
      await rewritten(store, 'sx60', 'Subject', "'user%25x:admin'");
      expect((await store.restore('sx60'))?.Subject).to.deep.equal(owner);
      expect(await store.deleteBySubject(owner)).to.equal(1);
    });

    it('logs one warning per read, naming the subject and the column, never the session id', async () => {
      const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
      await store.truncate();
      await rewritten(store, 'sx53-bearer-key', 'ImpersonatorId', "'user:'");

      const [restored, entries] = await logged(() => store.restore('sx53-bearer-key'));

      expect(restored).to.equal(null);
      expect(entries.map((e) => e.level)).to.deep.equal([LogLevel.Warn]);
      expect(entries[0].text).to.contain('user:u-42').and.to.contain('Impersonator').and.to.not.contain('sx53-bearer-key');
    });
  });

  // Application code may hand save or a pending touch anything; NULL is "never expires" in this table.
  describe('an Expiration that is not a valid DateTime is never written as NULL: save writes the epoch, a pending touch keeps the stored one', () => {
    const unreadable: Array<[string, () => unknown]> = [
      ['an invalid DateTime', () => DateTime.invalid('test')],
      ['DateTime.fromMillis(NaN)', () => DateTime.fromMillis(NaN)],
      ['a JS Date', () => new Date(Date.now() + 3_600_000)],
      ['an ISO string', () => DateTime.now().plus({ hours: 1 }).toISO()],
      ['a number of milliseconds', () => Date.now() + 3_600_000],
      ['null', () => null],
    ];

    async function column(sessionId: string): Promise<unknown> {
      const rows = (await (await sessionConnection()).select().from('user_sessions').where('SessionId', sessionId)) as Array<{ Expiration: unknown }>;
      return rows[0]?.Expiration;
    }

    function expectEpoch(stored: unknown) {
      expect(stored, 'NULL would mean the session never expires').to.not.be.null;
      expect(DateTime.fromISO(String(stored)).toMillis()).to.equal(0);
    }

    async function restoreAt(store: DbSessionStore, sessionId: string, at: DateTime) {
      const realNow = Settings.now;
      Settings.now = () => at.toMillis();
      try {
        return await store.restore(sessionId);
      } finally {
        Settings.now = realNow;
      }
    }

    async function expectStoredExpiration(store: DbSessionStore, sessionId: string, stored: DateTime) {
      const written = await column(sessionId);
      expect(written, 'NULL would mean the pending session never expires').to.not.be.null;
      expect(DateTime.fromISO(String(written)).toMillis()).to.equal(stored.toMillis());
      expect((await store.restore(sessionId))!.Expiration!.toMillis()).to.equal(stored.toMillis());
      expect(await restoreAt(store, sessionId, stored.plus({ seconds: 1 })), 'the pending session ends at its issued expiration').to.be.null;
    }

    for (const [name, value] of unreadable) {
      it(`save of ${name}`, async () => {
        const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
        await store.truncate();

        await store.save(Object.assign(new Session({ SessionId: 'x-save', Subject: user('u-x'), State: 'active', Data: new Map() }), { Expiration: value() }));

        expectEpoch(await column('x-save'));
        expect(await store.restore('x-save')).to.be.null;
        expect(await store.listBySubject(user('u-x'))).to.be.empty;
      });

      it(`touch of a pending session with ${name}`, async () => {
        const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
        await store.truncate();
        const stored = DateTime.now().plus({ minutes: 5 }).startOf('second');
        await store.save(new Session({ SessionId: 'x-touch', Subject: user('u-x'), State: 'pending', Expiration: stored, Data: new Map() }));

        expect(await store.touch(Object.assign(new Session({ SessionId: 'x-touch', Subject: user('u-x'), State: 'pending', Data: new Map() }), { Expiration: value() }))).to.equal(false);

        await expectStoredExpiration(store, 'x-touch', stored);
      });
    }

    it('save of a valid DateTime writes it verbatim', async () => {
      const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
      await store.truncate();
      const fixed = DateTime.now().plus({ hours: 1 }).startOf('second');

      await store.save(new Session({ SessionId: 'x-valid', Subject: user('u-x'), State: 'active', Expiration: fixed, Data: new Map() }));

      expect(DateTime.fromISO(String(await column('x-valid'))).toMillis()).to.equal(fixed.toMillis());
      expect((await store.restore('x-valid'))!.Expiration!.toMillis()).to.equal(fixed.toMillis());
    });

    it('touch of a pending session with a later DateTime keeps the stored expiration', async () => {
      const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
      await store.truncate();
      const stored = DateTime.now().plus({ minutes: 5 }).startOf('second');
      await store.save(new Session({ SessionId: 'x-valid', Subject: user('u-x'), State: 'pending', Expiration: stored, Data: new Map() }));

      const later = new Session({ SessionId: 'x-valid', Subject: user('u-x'), State: 'pending', Expiration: stored.plus({ minutes: 2 }), Data: new Map([['Ip', '203.0.113.7']]) });
      expect(await store.touch(later)).to.equal(false);

      await expectStoredExpiration(store, 'x-valid', stored);
      expect((await store.restore('x-valid'))!.Data.get('Ip')).to.equal('203.0.113.7');
    });

    it('touch of a pending session with an earlier DateTime keeps the stored expiration', async () => {
      const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
      await store.truncate();
      const stored = DateTime.now().plus({ minutes: 5 }).startOf('second');
      await store.save(new Session({ SessionId: 'x-valid', Subject: user('u-x'), State: 'pending', Expiration: stored, Data: new Map() }));

      expect(await store.touch(new Session({ SessionId: 'x-valid', Subject: user('u-x'), State: 'pending', Expiration: stored.minus({ minutes: 2 }), Data: new Map() }))).to.equal(false);

      await expectStoredExpiration(store, 'x-valid', stored);
    });

    it('touch of an active session with a later DateTime still renews its expiration', async () => {
      const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
      await store.truncate();
      const stored = DateTime.now().plus({ minutes: 5 }).startOf('second');
      await store.save(new Session({ SessionId: 'x-valid', Subject: user('u-x'), State: 'active', Expiration: stored, Data: new Map() }));

      expect(await store.touch(new Session({ SessionId: 'x-valid', Subject: user('u-x'), State: 'active', Expiration: stored.plus({ minutes: 2 }), Data: new Map() }))).to.equal(true);

      expect(DateTime.fromISO(String(await column('x-valid'))).toMillis()).to.be.greaterThan(stored.toMillis());
      expect(await restoreAt(store, 'x-valid', stored.plus({ seconds: 1 }))).to.not.be.null;
    });

    it('save of a session a never-expiring strategy leaves without Expiration writes NULL and the session stays live', async () => {
      const store = await bootStore({ expiration: { service: NeverExpiration.name } });
      await store.truncate();

      await store.save(new Session({ SessionId: 'x-never', Subject: user('u-x'), State: 'active', Data: new Map() }));

      expect(await column('x-never')).to.be.null;
      expect(await store.restore('x-never')).to.not.be.null;
    });

    it('touch of a session a never-expiring strategy renews without Expiration writes NULL and the session stays live', async () => {
      const store = await bootStore({ expiration: { service: NeverExpiration.name } });
      await store.truncate();
      await store.save(new Session({ SessionId: 'x-never', Subject: user('u-x'), State: 'active', Data: new Map() }));

      await store.touch(new Session({ SessionId: 'x-never', Subject: user('u-x'), State: 'active', Data: new Map() }));

      expect(await column('x-never')).to.be.null;
      expect(await store.restore('x-never')).to.not.be.null;
    });
  });

  describe('touch renews the stored row: the view supplies only Data', () => {
    const ABSOLUTE: IConformanceExpiration = { service: 'AbsoluteExpiration', ttl: 60 };
    const SLIDING: IConformanceExpiration = { service: 'SlidingExpiration', ttl: 60 };

    afterEach(() => sinon.restore());

    async function storedRow(sessionId: string): Promise<{ Expiration: number; Data: string; State: string } | undefined> {
      const rows = (await (await sessionConnection()).select().from('user_sessions').where('SessionId', sessionId)) as Array<{ Expiration: unknown; Data: string; State: string }>;
      return rows[0] && { Expiration: DateTime.fromISO(String(rows[0].Expiration)).toMillis(), Data: rows[0].Data, State: rows[0].State };
    }

    async function at<T>(instant: DateTime, run: () => Promise<T>): Promise<T> {
      const realNow = Settings.now;
      Settings.now = () => instant.toMillis();
      try {
        return await run();
      } finally {
        Settings.now = realNow;
      }
    }

    async function saveActive(store: DbSessionStore, sessionId: string, t0: DateTime): Promise<ISession> {
      await store.save(new Session({ SessionId: sessionId, Subject: user('u-r'), State: 'active', Creation: t0, Data: new Map() }));
      return (await store.restore(sessionId))!;
    }

    async function expectEndsAt(store: DbSessionStore, sessionId: string, end: DateTime) {
      expect((await storedRow(sessionId))!.Expiration, 'the column').to.equal(end.toMillis());
      expect((await store.restore(sessionId))!.Expiration!.toMillis(), 'restore').to.equal(end.toMillis());
      expect(await at(end.plus({ minutes: 1 }), () => store.restore(sessionId)), 'restore a minute after the end').to.be.null;
    }

    /** Runs `change` once, right after the first SELECT that follows, so between touch's read and its UPDATE. */
    async function betweenReadAndUpdate(change: () => Promise<unknown>): Promise<{ ran: boolean }> {
      const db = await sqlite();
      const execute = db.executeOnDb.bind(db);
      const state = { ran: false };
      sinon.stub(db, 'executeOnDb').callsFake(async (stmt: string, params: unknown[], context: QueryContext) => {
        const result = await execute(stmt, params, context);
        if (!state.ran && context === QueryContext.Select) {
          state.ran = true;
          await change();
        }
        return result;
      });
      return state;
    }

    it('absolute: a view with a later Expiration does not extend the session', async () => {
      const store = await makeProvider(ABSOLUTE);
      await store.truncate();
      const t0 = DateTime.now().startOf('second');
      const restored = await saveActive(store, 'r-later', t0);

      expect(await store.touch(new Session({ ...restored, Expiration: t0.plus({ minutes: 67 }) }))).to.equal(false);

      await expectEndsAt(store, 'r-later', t0.plus({ minutes: 60 }));
    });

    it('absolute: a view with Creation and Expiration +2 h does not extend the session', async () => {
      const store = await makeProvider(ABSOLUTE);
      await store.truncate();
      const t0 = DateTime.now().startOf('second');
      const restored = await saveActive(store, 'r-moved', t0);

      await store.touch(new Session({ ...restored, Creation: t0.plus({ hours: 2 }), Expiration: t0.plus({ minutes: 60, hours: 2 }) }));

      await expectEndsAt(store, 'r-moved', t0.plus({ minutes: 60 }));
    });

    it('capped: a view with Creation +2 h does not move the cap', async () => {
      const store = await makeProvider({ service: 'SlidingCappedExpiration', ttl: 30, maxLifetime: 60 });
      await store.truncate();
      const t0 = DateTime.now().startOf('second');
      const restored = await saveActive(store, 'r-capped', t0);
      const view = () => new Session({ ...restored, Creation: t0.plus({ hours: 2 }) });

      await at(t0.plus({ minutes: 20 }), () => store.touch(view()));
      await at(t0.plus({ minutes: 45 }), () => store.touch(view()));

      await expectEndsAt(store, 'r-capped', t0.plus({ minutes: 60 }));
    });

    it('absolute: a view with an earlier Expiration does not shorten the session', async () => {
      const store = await makeProvider(ABSOLUTE);
      await store.truncate();
      const t0 = DateTime.now().startOf('second');
      const restored = await saveActive(store, 'r-earlier', t0);

      expect(await store.touch(new Session({ ...restored, Expiration: t0.plus({ minutes: 10 }) }))).to.equal(false);

      await expectEndsAt(store, 'r-earlier', t0.plus({ minutes: 60 }));
    });

    it('sliding still renews to now + ttl, returns true and hands the written instant back on the view', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      const t0 = DateTime.now().startOf('second');
      const view = await saveActive(store, 'r-sliding', t0);

      expect(await at(t0.plus({ minutes: 10 }), () => store.touch(view))).to.equal(true);

      await expectEndsAt(store, 'r-sliding', t0.plus({ minutes: 70 }));
      expect(view.Expiration!.toMillis()).to.equal(t0.plus({ minutes: 70 }).toMillis());
    });

    it('touch of a row whose stored Creation is not a valid instant returns false, writes nothing, and restore stays null', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      const view = await saveActive(store, 'r-creation', DateTime.now().startOf('second'));
      const before = await storedRow('r-creation');
      await (await sqlite()).executeOnDb('UPDATE user_sessions SET CreatedAt = ? WHERE SessionId = ?', ['not a date', 'r-creation'], QueryContext.Update);

      expect(await store.touch(new Session({ ...view, Data: new Map([['Ip', '203.0.113.7']]) }))).to.equal(false);

      expect(await storedRow('r-creation')).to.deep.equal(before);
      expect(await store.restore('r-creation')).to.be.null;
    });

    it('a save that lands between the read and the UPDATE loses to the touch, as before step B', async () => {
      const store = await makeProvider(ABSOLUTE);
      await store.truncate();
      const t0 = DateTime.now().startOf('second');
      const view = await saveActive(store, 'r-save', t0);
      await betweenReadAndUpdate(async () => {
        await store.save(new Session({ ...view, Data: new Map(), Expiration: t0.plus({ minutes: 90 }) }));
      });

      expect(await store.touch(new Session({ ...view }))).to.equal(false);

      await expectEndsAt(store, 'r-save', t0.plus({ minutes: 60 }));
    });

    it('touch of a row whose stored Data does not decode returns false and writes nothing', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      const exp = DateTime.now().plus({ minutes: 10 });
      await (await sessionConnection()).insert().into('user_sessions').values({ SessionId: 'r-corrupt', CreatedAt: DateTime.now(), Expiration: exp, Data: '{not json', Subject: 'user:u-r', State: 'active' });
      const before = await storedRow('r-corrupt');

      expect(await store.touch(new Session({ SessionId: 'r-corrupt', Subject: user('u-r'), State: 'active', Expiration: exp, Data: new Map() }))).to.equal(false);

      expect(await store.restore('r-corrupt')).to.equal(null);
      expect(await storedRow('r-corrupt')).to.deep.equal(before);
    });

    // SQLite compares the text, and the '+' of such a year sorts before any other date.
    it('touch of a session that ends in the year 10000 returns false', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      await store.save(new Session({ SessionId: 'r-10000', Subject: user('u-r'), State: 'active', Expiration: DateTime.utc(10000), Data: new Map() }));
      const before = await storedRow('r-10000');

      expect(await store.touch((await store.restore('r-10000'))!, 'theme')).to.equal(false);

      expect(await storedRow('r-10000')).to.deep.equal(before);
    });

    const RACES: Array<[string, (sessionId: string) => Promise<void>]> = [
      [
        'deleted',
        async (sessionId) => {
          await DbSession.destroy(sessionId);
        },
      ],
      [
        'expired',
        async (sessionId) => {
          await DbSession.update({ Expiration: DateTime.now().minus({ minutes: 1 }) }).where('SessionId', sessionId);
        },
      ],
      [
        'moved to another State',
        async (sessionId) => {
          await DbSession.update({ State: 'pending' }).where('SessionId', sessionId);
        },
      ],
    ];

    for (const [name, change] of RACES) {
      it(`a row ${name} between the read and the UPDATE: touch returns false, writes nothing and leaves the view as passed`, async () => {
        const store = await makeProvider(SLIDING);
        await store.truncate();
        const view = await saveActive(store, 'r-race', DateTime.now().startOf('second'));
        const passed = view.Expiration;
        view.Data.set('Ip', '203.0.113.7');
        let after!: Awaited<ReturnType<typeof storedRow>>;
        const between = await betweenReadAndUpdate(async () => {
          await change('r-race');
          after = await storedRow('r-race');
        });

        expect(await store.touch(view)).to.equal(false);

        expect(between.ran, 'the change ran between the read and the UPDATE').to.equal(true);
        expect(await storedRow('r-race')).to.deep.equal(after);
        expect(view.Expiration).to.equal(passed);
      });
    }

    it('a pending touch never writes an expiration, also when the row changed between the read and the UPDATE', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      const t0 = DateTime.now().startOf('second');
      await store.save(new Session({ SessionId: 'r-pending', Subject: user('u-r'), State: 'pending', Creation: t0, Expiration: t0.plus({ minutes: 5 }), Data: new Map() }));
      const view = (await store.restore('r-pending'))!;
      const between = await betweenReadAndUpdate(async () => {
        await DbSession.update({ Expiration: t0.plus({ minutes: 3 }) }).where('SessionId', 'r-pending');
      });

      expect(await store.touch(view)).to.equal(false);

      expect(between.ran).to.equal(true);
      await expectEndsAt(store, 'r-pending', t0.plus({ minutes: 3 }));
    });

    it('a pending touch leaves the view as passed in', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      const t0 = DateTime.now().startOf('second');
      await store.save(new Session({ SessionId: 'r-pending-view', Subject: user('u-r'), State: 'pending', Creation: t0, Expiration: t0.plus({ minutes: 5 }), Data: new Map() }));
      const view = new Session({ SessionId: 'r-pending-view', Subject: user('u-r'), State: 'pending', Creation: t0, Expiration: t0.plus({ minutes: 7 }), Data: new Map() });

      expect(await store.touch(view)).to.equal(false);
      expect(view.Expiration!.toMillis(), 'a pending touch leaves the view as passed in').to.equal(t0.plus({ minutes: 7 }).toMillis());
      await expectEndsAt(store, 'r-pending-view', t0.plus({ minutes: 5 }));
    });

    it('inside a caller transaction the read and the UPDATE run in that transaction', async () => {
      const store = await makeProvider(SLIDING);
      await store.truncate();
      const db = await sqlite();
      const execute = db.executeOnDb.bind(db);
      const outside: string[] = [];
      sinon.stub(db, 'executeOnDb').callsFake(async (stmt: string, params: unknown[], context: QueryContext) => {
        if (stmt.includes('user_sessions') && db.Transactions.Current === undefined) {
          outside.push(stmt);
        }
        return execute(stmt, params, context);
      });

      await expect(
        db.transaction(async () => {
          await store.save(new Session({ SessionId: 'r-trx', Subject: user('u-r'), State: 'active', Expiration: DateTime.now().plus({ minutes: 5 }), Data: new Map() }));
          expect(await store.touch(new Session({ SessionId: 'r-trx', Subject: user('u-r'), State: 'active', Data: new Map() }))).to.equal(true);
          throw new Error('roll back');
        }),
      ).to.be.rejectedWith('roll back');

      expect(outside).to.be.empty;
      expect(await store.restore('r-trx')).to.be.null;
    });
  });

  // Drivers with a json type (mysql2, pg) answer Data already parsed, SQLite and MSSQL answer the text. Both shapes are
  // read by the store, and both are pinned here.
  describe('session Data: json column (object) and text column (string)', () => {
    const CREATED = DateTime.fromISO('2030-01-02T03:04:05.000Z');
    const EXPIRES = DateTime.fromISO('2030-01-02T04:04:05.000Z');

    // A Map-typed VALUE inside the session map: the reviver has to rebuild a tag
    // nested one level down, not just the top-level wrapper. A Set and a DateTime
    // ride along because they are the other two tagged types the codec emits.
    function payload() {
      return new Map<string, unknown>([
        ['Owner', '72beaf78-0000-4000-8000-000000000001'],
        ['TwoFactorPending', true],
        [
          'Preferences',
          new Map<string, unknown>([
            ['lang', 'pl'],
            ['perPage', 25],
          ]),
        ],
        ['Roles', new Set(['admin', 'user'])],
        ['Issued', CREATED],
      ]);
    }

    function row(data: unknown): DbSession {
      return {
        SessionId: 'representation-probe',
        Subject: 'user:72beaf78-0000-4000-8000-000000000001',
        ImpersonatorId: null,
        State: 'active',
        CreatedAt: CREATED,
        Expiration: EXPIRES,
        Data: data,
      } as unknown as DbSession;
    }

    function assertPayload(data: Map<string, unknown>, label: string) {
      expect(data, `${label}: must decode to a Map`).to.be.instanceOf(Map);
      expect(data.size, `${label}: entry count`).to.equal(5);
      expect(data.get('Owner'), `${label}: Owner`).to.equal('72beaf78-0000-4000-8000-000000000001');
      expect(data.get('TwoFactorPending'), `${label}: TwoFactorPending`).to.equal(true);

      const prefs = data.get('Preferences') as Map<string, unknown>;
      expect(prefs, `${label}: nested Map must survive as a Map`).to.be.instanceOf(Map);
      expect(prefs.get('lang')).to.equal('pl');
      expect(prefs.get('perPage')).to.equal(25);

      const roles = data.get('Roles') as Set<string>;
      expect(roles, `${label}: nested Set must survive as a Set`).to.be.instanceOf(Set);
      expect([...roles].sort()).to.deep.equal(['admin', 'user']);

      const issued = data.get('Issued') as DateTime;
      expect(DateTime.isDateTime(issued), `${label}: nested DateTime must survive as a DateTime`).to.equal(true);
      expect(issued.toMillis()).to.equal(CREATED.toMillis());
    }

    it('decodes an already-parsed object and the equivalent string to the identical session', async () => {
      const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });

      const encoded = encodeSessionData(payload());

      // exactly what mysql2 does to a json column before the ORM ever sees it
      const asObject = JSON.parse(encoded) as unknown;
      expect(typeof asObject, 'the json-column representation must be an object, not a string').to.equal('object');

      const fromJsonColumn = (store as any).toSession(row(asObject)) as ISession;
      const fromTextColumn = (store as any).toSession(row(encoded)) as ISession;

      assertPayload(fromJsonColumn.Data, 'json column (object)');
      assertPayload(fromTextColumn.Data, 'text column (string)');

      // identical, entry for entry, not merely both non-empty
      expect([...fromJsonColumn.Data.keys()]).to.deep.equal([...fromTextColumn.Data.keys()]);
      expect(fromJsonColumn.SessionId).to.equal(fromTextColumn.SessionId);
      expect({ ...fromJsonColumn.Subject }).to.deep.equal({ ...fromTextColumn.Subject });
    });

    it('decodes a parsed object to the same Map, tags included', () => {
      assertPayload(decodeSessionData(JSON.parse(encodeSessionData(payload()))), 'decodeSessionData(object)');
    });

    it('records the create migration on startup', async () => {
      await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
      const connection = await sessionConnection();

      const applied = (await connection.select().from('spinajs_migration')) as Array<{ Migration: string }>;
      expect(applied.map((r) => r.Migration)).to.include('UserSessionDBSqlMigration_2022_06_28_01_20_00');
    });

    it('round-trips a saved session back out of the store with its structural types intact', async () => {
      const store = await makeProvider({ service: 'SlidingExpiration', ttl: 60 });
      await store.truncate();

      await store.save(
        new Session({
          SessionId: 'round-trip',
          Subject: user('u-42'),
          State: 'active',
          Expiration: EXPIRES,
          Data: payload(),
        }),
      );

      const restored = await store.restore('round-trip');

      expect(restored, 'session must come back').to.not.be.null;
      assertPayload(restored!.Data, 'write -> read round trip');
    });
  });

  describe('a row stored with a NULL Expiration', () => {
    const facts = (): AuthnFacts => ({ method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date() });

    /** As code before the store fixes or a hand edit left it. */
    const nullExpiration = async (sessionId: string) => (await sessionConnection()).update().in('user_sessions').update({ Expiration: null }).where('SessionId', sessionId);

    async function boot() {
      const store = await bootStore({ expiration: { service: 'AbsoluteExpiration', ttl: 60 }, pendingTtlSeconds: 300 });
      await store.truncate();
      return { store, issuer: await DI.resolve(DefaultSessionIssuer) };
    }

    const seed = (store: DbSessionStore, sessionId: string, state: 'active' | 'pending') => store.save(new Session({ SessionId: sessionId, Subject: user('u-sweep'), State: state, Expiration: DateTime.now().plus({ minutes: 5 }), Data: new Map() }));

    it('a pending row stored with NULL is not restored, not listed, and swept', async () => {
      const { store } = await boot();
      await seed(store, 'k-pending-null', 'pending');
      await seed(store, 'k-active-null', 'active');
      await nullExpiration('k-pending-null');
      await nullExpiration('k-active-null');

      expect(await store.restore('k-pending-null')).to.be.null;
      expect((await store.listBySubject(user('u-sweep'))).map((s) => s.SessionId)).to.deep.equal(['k-active-null']);
      expect(await store.cleanupExpired(), 'a pending row without an expiration is never swept otherwise').to.equal(1);
      expect((await DbSession.all()).map((r) => r.SessionId), 'a never-expiring active session is kept').to.deep.equal(['k-active-null']);
    });

    it('a row with a NULL State and a NULL Expiration is swept, as it counts as expired', async () => {
      const { store } = await boot();
      await seed(store, 'k-state-null', 'active');
      await (await sessionConnection()).update().in('user_sessions').update({ State: null, Expiration: null }).where('SessionId', 'k-state-null');

      expect(await store.restore('k-state-null')).to.be.null;
      expect(await store.cleanupExpired()).to.equal(1);
      expect(await DbSession.all()).to.deep.equal([]);
    });

    it('the sweep keeps a live pending row while it removes a pending row stored with NULL', async () => {
      const { store } = await boot();
      await seed(store, 'k-pending-live', 'pending');
      await seed(store, 'k-pending-dead', 'pending');
      await nullExpiration('k-pending-dead');

      expect(await store.cleanupExpired()).to.equal(1);
      expect((await DbSession.all()).map((r) => r.SessionId), 'a pending login inside its TTL must survive the sweep').to.deep.equal(['k-pending-live']);
    });

    /** Runs `sql` once, right after the sweep's SELECT of pending rows without an expiration returned. */
    function afterPendingSelect(connection: unknown, sql: string): { fired(): boolean; restore(): void } {
      type Executor = { executeOnDb(sql: string, bindings: unknown[], context: QueryContext): Promise<unknown> };
      const target = connection as Executor;
      const original = target.executeOnDb.bind(target);
      let fired = false;
      target.executeOnDb = async (s, bindings, context) => {
        const result = await original(s, bindings, context);
        if (!fired && context === QueryContext.Select && /is null/i.test(s) && /user_sessions/i.test(s)) {
          fired = true;
          await original(sql, [], QueryContext.Update);
        }
        return result;
      };
      return { fired: () => fired, restore: () => void delete (target as Partial<Executor>).executeOnDb };
    }

    for (const [label, sql] of [
      ['an expiration', "UPDATE user_sessions SET Expiration = '2999-01-01T00:00:00.000Z' WHERE SessionId = 'k-race'"],
      ['State active', "UPDATE user_sessions SET State = 'active' WHERE SessionId = 'k-race'"],
    ] as const) {
      it(`a pending row stored with NULL that gets ${label} between the sweep's select and delete is kept`, async () => {
        const { store } = await boot();
        await seed(store, 'k-race', 'pending');
        await nullExpiration('k-race');
        const hook = afterPendingSelect(await sessionConnection(), sql);
        try {
          expect(await store.cleanupExpired()).to.equal(0);
        } finally {
          hook.restore();
        }
        expect(hook.fired()).to.equal(true);
        expect((await DbSession.all()).map((r) => r.SessionId)).to.deep.equal(['k-race']);
      });
    }

    it('elevate of a pending row stored with NULL is refused', async () => {
      const { store, issuer } = await boot();
      const pd = await issuer.issue(user('u-null'), facts(), { pending: { steps: ['totp'] } });
      await nullExpiration(storageKeyOf(pd.id));

      await expect(issuer.elevate(pd, { mfa: ['totp'] }), 'one MFA code would give an aal2 session that never expires').to.be.rejected;
      expect(await issuer.restore(pd.id)).to.be.null;
      expect(await store.listBySubject(user('u-null'))).to.deep.equal([]);
    });

    it('an active row stored with NULL stays live', async () => {
      const { store, issuer } = await boot();
      const active = await issuer.issue(user('u-forever'), facts());
      await nullExpiration(storageKeyOf(active.id));

      expect(await issuer.restore(active.id)).to.not.be.null;
      expect(await store.listBySubject(user('u-forever'))).to.have.length(1);
    });
  });
});
