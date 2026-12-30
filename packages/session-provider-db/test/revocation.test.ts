import 'mocha';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import sinon from 'sinon';
import { QueryContext } from '@spinajs/orm';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { UserSession } from '@spinajs/authn-session';
import type { ISession } from '@spinajs/authn-session';
import type { DbSessionStore } from '../src/index.js';
import { DbSession } from '../src/models/DbSession.js';
import { bootStore, disposeStore, sessionConnection, storedKeys } from './support.js';

const alice = { type: 'user', id: 'alice' };
const bob = { type: 'user', id: 'bob' };
const OF_ALICE = { Subject: alice, ExternalKey: 'idp-1', Tenant: 'acme' };
const inMinutes = (minutes: number) => DateTime.now().plus({ minutes });

describe('db session provider revocation', function () {
  this.timeout(15000);

  let store: DbSessionStore;

  const save = (SessionId: string, extra: Partial<ISession>) => store.save(new UserSession({ SessionId, Subject: bob, State: 'active', Expiration: inMinutes(5), Data: new Map(), ...extra }));

  beforeEach(async () => {
    store = await bootStore();

    await save('live', OF_ALICE);
    await save('never-ends', OF_ALICE);
    await save('pending', { ...OF_ALICE, State: 'pending' });
    await save('pending-without-end', { ...OF_ALICE, State: 'pending' });
    await save('expired', { ...OF_ALICE, Expiration: inMinutes(-1) });
    await save('impersonated', { Impersonator: alice });
    await save('other', {});
    await DbSession.update({ Expiration: null }).whereIn('SessionId', ['never-ends', 'pending-without-end']);
  });

  afterEach(() => sinon.restore());

  after(async () => {
    await disposeStore();
  });

  const LEFT_BY_COLUMN = ['impersonated', 'other'];
  const { Select, Delete } = QueryContext;
  const REVOCATIONS: [name: string, revoke: () => Promise<number>, live: number, left: string[], statements?: QueryContext[]][] = [
    ['deleteBySubject', () => store.deleteBySubject(alice), 3, LEFT_BY_COLUMN, [Select, Delete, Delete]],
    ['deleteBySubject with impersonations', () => store.deleteBySubject(alice, { includeImpersonations: true }), 4, ['other'], [Select, Delete, Delete]],
    ['deleteBySubject except one', () => store.deleteBySubject(alice, { includeImpersonations: true, except: 'live' }), 3, ['live', 'other'], [Select, Delete, Delete]],
    ['deleteByExternalKey', () => store.deleteByExternalKey('idp-1'), 3, LEFT_BY_COLUMN],
    ['deleteByTenant', () => store.deleteByTenant('acme'), 3, LEFT_BY_COLUMN],
  ];

  for (const [name, revoke, live, left, expected = [Delete, Delete]] of REVOCATIONS) {
    it(`${name} deletes every session it selects and counts the live ones`, async () => {
      const statements = sinon.spy(SqliteOrmDriver.prototype, 'executeOnDb');

      expect(await revoke()).to.equal(live);

      expect(statements.getCalls().map((c) => c.args[2])).to.deep.equal(expected);
      expect((await storedKeys()).sort()).to.deep.equal(left);
    });
  }

  for (const damage of [{ Data: '{not json' }, { Expiration: 'not a date' }, { ImpersonatorId: 'user:' }]) {
    it(`a row with an unreadable ${Object.keys(damage)[0]} is deleted with its subject and not counted`, async () => {
      await (await sessionConnection()).update().in('user_sessions').update(damage).where('SessionId', 'live');

      expect(await store.deleteBySubject(alice)).to.equal(2);
      expect((await storedKeys()).sort()).to.deep.equal(LEFT_BY_COLUMN);
    });
  }

  it('a session saved while the subject is revoked ends too', async () => {
    const connection = (await sessionConnection()) as SqliteOrmDriver;
    const execute = connection.executeOnDb.bind(connection);
    let rotated = false;
    sinon.stub(connection, 'executeOnDb').callsFake(async (stmt, params, context) => {
      const result: unknown = await execute(stmt, params, context);
      if (context === QueryContext.Delete && !rotated) {
        rotated = true;
        await save('rotated', OF_ALICE);
      }
      return result;
    });

    expect(await store.deleteBySubject(alice)).to.equal(3);

    expect(rotated).to.equal(true);
    expect((await storedKeys()).sort()).to.deep.equal(LEFT_BY_COLUMN);
  });
});
