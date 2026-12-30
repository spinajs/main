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
    store = await bootStore({ expiration: { service: 'SlidingExpiration', ttl: 60 }, db: { cleanupInterval: 3_600_000 } });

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
  const REVOCATIONS: [name: string, revoke: () => Promise<number>, live: number, left: string[]][] = [
    ['deleteBySubject', () => store.deleteBySubject(alice), 3, LEFT_BY_COLUMN],
    ['deleteBySubject with impersonations', () => store.deleteBySubject(alice, { includeImpersonations: true }), 4, ['other']],
    ['deleteBySubject except one', () => store.deleteBySubject(alice, { includeImpersonations: true, except: 'live' }), 3, ['live', 'other']],
    ['deleteByExternalKey', () => store.deleteByExternalKey('idp-1'), 3, LEFT_BY_COLUMN],
    ['deleteByTenant', () => store.deleteByTenant('acme'), 3, LEFT_BY_COLUMN],
  ];

  for (const [name, revoke, live, left] of REVOCATIONS) {
    it(`${name} deletes every session it selects, counts the live ones and reads no row`, async () => {
      const statements = sinon.spy(SqliteOrmDriver.prototype, 'executeOnDb');

      expect(await revoke()).to.equal(live);

      expect(statements.getCalls().map((c) => c.args[2])).to.deep.equal([QueryContext.Delete, QueryContext.Delete]);
      expect((await storedKeys()).sort()).to.deep.equal(left);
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
