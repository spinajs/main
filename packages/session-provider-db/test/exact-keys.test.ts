import 'mocha';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import { UserSession } from '@spinajs/authn-session';
import type { ISession } from '@spinajs/authn-session';
import { createTestDatabase } from '@spinajs/testing-orm';
import type { TestDatabase } from '@spinajs/testing-orm';
import type { DbSessionStore } from '../src/index.js';
import { bootStore, disposeStore, sessionConnection, storedKeys } from './support.js';

const alice = { type: 'user', id: 'alice' };
const Alice = { type: 'user', id: 'Alice' };

/** On SQLite, whose `=` is exact already, the columns get a collation that ignores case, as on a MySQL or SQL Server database. */
async function ignoreCase(): Promise<void> {
  const schema = (await sessionConnection()).schema();
  for (const column of ['Subject', 'ImpersonatorId', 'Tenant']) {
    await schema.alterTable('user_sessions', (table) => {
      table.string(column, 100).collation('NOCASE').modify();
    });
  }
}

describe('db session provider compares owners and tenants exactly', function () {
  this.timeout(60000);

  let pglite: TestDatabase;

  before(async () => {
    pglite = await createTestDatabase({ connection: 'session-provider-connection' });
  });

  after(async () => {
    await disposeStore();
    await pglite.dispose();
  });

  const ENGINES: [name: string, boot: () => Promise<DbSessionStore>][] = [
    [
      'SQLite, columns that ignore case',
      async () => {
        const store = await bootStore();
        await ignoreCase();
        return store;
      },
    ],
    ['PGlite', () => bootStore({}, { ...pglite.config, Filename: undefined })],
  ];

  for (const [engine, boot] of ENGINES) {
    describe(engine, () => {
      const SAVED = ['imp-Alice', 'imp-alice', 'of-Alice', 'of-alice', 'tenant-Acme', 'tenant-acme'];
      let store: DbSessionStore;

      beforeEach(async () => {
        store = await boot();
        await store.truncate();
        const save = (SessionId: string, extra: Partial<ISession>) => store.save(new UserSession({ SessionId, Subject: { type: 'user', id: 'bob' }, State: 'active', Expiration: DateTime.now().plus({ minutes: 5 }), Data: new Map(), ...extra }));
        await save('of-alice', { Subject: alice });
        await save('of-Alice', { Subject: Alice });
        await save('imp-alice', { Impersonator: alice });
        await save('imp-Alice', { Impersonator: Alice });
        await save('tenant-acme', { Tenant: 'acme' });
        await save('tenant-Acme', { Tenant: 'Acme' });
      });

      const REVOCATIONS: [name: string, revoke: () => Promise<number>, ended: string[]][] = [
        ['deleteBySubject', () => store.deleteBySubject(alice), ['of-alice']],
        ['deleteBySubject with impersonations', () => store.deleteBySubject(alice, { includeImpersonations: true }), ['of-alice', 'imp-alice']],
        ['deleteByTenant', () => store.deleteByTenant('acme'), ['tenant-acme']],
      ];

      for (const [name, revoke, ended] of REVOCATIONS) {
        it(`${name} leaves the sessions of a key that differs in case`, async () => {
          expect(await revoke()).to.equal(ended.length);
          expect((await storedKeys()).sort()).to.deep.equal(SAVED.filter((key) => !ended.includes(key)));
        });
      }

      it('listBySubject lists only the sessions of its own key', async () => {
        const keys = async (includeImpersonations: boolean) => (await store.listBySubject(alice, { includeImpersonations })).map((s) => s.SessionId).sort();

        expect(await keys(false)).to.deep.equal(['of-alice']);
        expect(await keys(true)).to.deep.equal(['imp-alice', 'of-alice']);
      });
    });
  }
});
