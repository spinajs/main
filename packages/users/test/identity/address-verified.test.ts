import { DI } from '@spinajs/di';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import * as sinon from 'sinon';
import { DefaultQueueService } from '@spinajs/queue';
import { IdentityAddressVerifier, SecretStore } from '@spinajs/authn/contracts';
import { MemorySecretStore, ScriptedActionHook } from '@spinajs/authn-testing';
import { Orm } from '@spinajs/orm';
import { PgliteOrmDriver } from '@spinajs/orm-pglite';
import { createTestDatabase, type TestDatabase } from '@spinajs/testing-orm';

import { updateUser } from '../../src/actions.js';
import { UserAddressVerifier, UserIdentityStore } from '../../src/index.js';
import type { User } from '../../src/index.js';
import { withHook } from '../hooks/support.js';
import { bootUsersDb, registerUsersTestHost, seedUser, storedUser } from '../support/users-db.js';

const AT = new Date('2026-10-21T09:15:00.000Z');

describe('users: the verified address (FEAT-2)', function () {
  this.timeout(30000);

  let store: UserIdentityStore;
  let database: TestDatabase;

  // The other users suites run on sqlite; this one gets a fresh schema of the shared PGlite instance per test.
  before(() => {
    registerUsersTestHost();
    DI.register(PgliteOrmDriver).as('orm-driver-pglite');
  });

  beforeEach(async () => {
    database = await createTestDatabase({ connection: 'sqlite' });
    await bootUsersDb((config) => {
      const connections = config.get<Array<{ Name: string }>>('db.Connections', []);
      config.set(
        'db.Connections',
        connections.map((c) => (c.Name === 'sqlite' ? { ...database.config } : c)),
      );
    });
    sinon.stub(DefaultQueueService.prototype, 'emit').resolves(undefined);
    store = new UserIdentityStore();
  });

  afterEach(async () => {
    sinon.restore();
    // The suites only drop the Orm from the cache; disconnecting it lets go of the shared PGlite instance.
    await DI.get(Orm)?.dispose();
    DI.clearCache();
    await database.dispose();
  });

  it('UserAddressVerifier is the registered IdentityAddressVerifier', async () => {
    expect(await DI.resolve(IdentityAddressVerifier)).to.be.instanceOf(UserAddressVerifier);
  });

  it('a new user reports addressVerified false', async () => {
    const { ref } = await seedUser({ login: 'fresh-address' });
    expect((await store.status(ref)).addressVerified).to.eq(false);
  });

  it('an unknown identity reports addressVerified false', async () => {
    expect((await store.status({ type: 'user', id: '00000000-0000-4000-8000-000000000000' })).addressVerified).to.eq(false);
  });

  it('after markVerified the user reports addressVerified true and EmailVerifiedAt holds the time', async () => {
    const { ref } = await seedUser({ login: 'verified-address' });
    await new UserAddressVerifier().markVerified(ref, AT);

    expect((await store.status(ref)).addressVerified).to.eq(true);
    expect((await storedUser(ref.id)).EmailVerifiedAt?.toMillis()).to.eq(AT.getTime());
  });

  it('a second markVerified keeps the first time', async () => {
    const { ref } = await seedUser({ login: 'verified-twice' });
    const verifier = new UserAddressVerifier();
    await verifier.markVerified(ref, AT);
    await verifier.markVerified(ref, new Date(AT.getTime() + 60_000));

    expect((await storedUser(ref.id)).EmailVerifiedAt?.toMillis()).to.eq(AT.getTime());
  });

  it('markVerified marks only the address it is told: another one, also in other letter case, stays unverified', async () => {
    const { ref, user } = await seedUser({ login: 'verified-bound' });
    const verifier = new UserAddressVerifier();
    await verifier.markVerified(ref, AT, 'other@seed.test');
    await verifier.markVerified(ref, AT, user.Email.toUpperCase());
    expect((await storedUser(ref.id)).EmailVerifiedAt).to.not.be.ok;

    await verifier.markVerified(ref, AT, user.Email);
    expect((await storedUser(ref.id)).EmailVerifiedAt?.toMillis()).to.eq(AT.getTime());
  });

  it('markVerified of an unknown or non-user identity changes nothing and does not throw', async () => {
    const verifier = new UserAddressVerifier();
    await verifier.markVerified({ type: 'user', id: '00000000-0000-4000-8000-000000000000' }, AT);
    await verifier.markVerified({ type: 'service', id: 's1' }, AT);
  });

  async function verifiedUser(login: string) {
    const { ref } = await seedUser({ login });
    await new UserAddressVerifier().markVerified(ref, AT);
    return { ref, user: await storedUser(ref.id) };
  }

  it('updateUser clears EmailVerifiedAt when Email changes and keeps it otherwise', async () => {
    const { ref, user } = await verifiedUser('mark-moves');
    await updateUser(user, { Login: 'mark-moves-2' });
    expect((await storedUser(ref.id)).EmailVerifiedAt?.toMillis()).to.eq(AT.getTime());

    await updateUser(user, { Email: 'mark-moved@seed.test' });
    expect((await storedUser(ref.id)).EmailVerifiedAt).to.not.be.ok;
    expect((await store.status(ref)).addressVerified).to.eq(false);
  });

  it('updateUser clears a mark set after the row was loaded', async () => {
    const { user, ref } = await seedUser({ login: 'mark-stale' });
    await new UserAddressVerifier().markVerified(ref, AT);
    await updateUser(user, { Email: 'mark-stale-2@seed.test' });
    expect((await storedUser(ref.id)).EmailVerifiedAt).to.not.be.ok;
  });

  it('updateUser clears the mark when the caller assigned Email before the call', async () => {
    const { ref, user } = await verifiedUser('mark-assigned');
    user.Email = 'mark-assigned-2@seed.test';
    await updateUser(user);
    expect((await storedUser(ref.id)).EmailVerifiedAt).to.not.be.ok;
  });

  it('updateUser keeps an EmailVerifiedAt the patch sets with the new Email', async () => {
    const { ref, user } = await verifiedUser('mark-proved');
    const at = DateTime.fromISO('2026-12-16T10:00:00Z');
    await updateUser(user, { Email: 'mark-proved-2@seed.test', EmailVerifiedAt: at });
    expect((await storedUser(ref.id)).EmailVerifiedAt?.toMillis()).to.eq(at.toMillis());
  });

  for (const purpose of ['verify', 'reset', 'invite', 'email-code']) {
    it(`a changed Email voids the ${purpose} secret mailed to the old address; another update does not`, async () => {
      DI.register(MemorySecretStore).as(SecretStore);
      try {
        const { ref, user } = await verifiedUser(`void-${purpose}`);
        const secrets = await DI.resolve<SecretStore>(SecretStore);
        const kept = await secrets.issue(ref, purpose, 600);
        await updateUser(user, { Login: `void-${purpose}-2` });
        expect(await secrets.redeem(ref, purpose, kept)).to.eq(true);

        const mailed = await secrets.issue(ref, purpose, 600);
        await updateUser(user, { Email: `void-${purpose}-new@seed.test` });
        expect(await secrets.redeem(ref, purpose, mailed)).to.eq(false);
      } finally {
        DI.unregister(MemorySecretStore);
      }
    });
  }

  it('a secret issued while the address is being written, so mailed to the old one, is void too', async () => {
    DI.register(MemorySecretStore).as(SecretStore);
    try {
      const { ref, user } = await verifiedUser('void-race');
      const secrets = await DI.resolve<SecretStore>(SecretStore);
      const write = user.update.bind(user);
      let raced = '';
      sinon.stub(user, 'update').callsFake(async (data) => {
        raced = await secrets.issue(ref, 'reset', 600);
        return write(data);
      });

      await updateUser(user, { Email: 'void-race-new@seed.test' });

      expect(raced).to.not.eq('');
      expect(await secrets.redeem(ref, 'reset', raced)).to.eq(false);
    } finally {
      DI.unregister(MemorySecretStore);
    }
  });

  describe('an EmailVerifiedAt of the patch, when a users.update hook rewrites Email', () => {
    const PROVED = DateTime.fromISO('2026-12-16T10:00:00Z');
    const rewriting = (data: Record<string, unknown>) => {
      const hook = new ScriptedActionHook();
      hook.tamper('users.update', (input) => {
        Object.assign(input.data, data);
      });
      return hook;
    };

    it('is dropped: it proves the address of the caller, not the one of the hook', async () => {
      const { ref, user } = await verifiedUser('hook-moves');
      await withHook(rewriting({ Email: 'hook-other@seed.test' }), () => updateUser(user, { Email: 'hook-asked@seed.test', EmailVerifiedAt: PROVED }));

      const now = await storedUser(ref.id);
      expect(now.Email).to.eq('hook-other@seed.test');
      expect(now.EmailVerifiedAt).to.not.be.ok;
    });

    it('is dropped as a Date too, of which the hook gets a copy', async () => {
      const { ref, user } = await verifiedUser('hook-moves-date');
      const data: Partial<User> = { Email: 'hook-asked-date@seed.test' };
      Reflect.set(data, 'EmailVerifiedAt', PROVED.toJSDate());
      await withHook(rewriting({ Email: 'hook-other-date@seed.test' }), () => updateUser(user, data));

      expect((await storedUser(ref.id)).EmailVerifiedAt).to.not.be.ok;
    });

    it('does not mark the old address when the hook keeps it', async () => {
      const { ref, user } = await seedUser({ login: 'hook-keeps' });
      await withHook(rewriting({ Email: 'hook-keeps@seed.test' }), () => updateUser(user, { Email: 'hook-asked-2@seed.test', EmailVerifiedAt: PROVED }));

      const now = await storedUser(ref.id);
      expect(now.Email).to.eq('hook-keeps@seed.test');
      expect(now.EmailVerifiedAt).to.not.be.ok;
    });

    it('is kept when the hook changed something else, and when the hook set it itself', async () => {
      const other = await verifiedUser('hook-login');
      await withHook(rewriting({ Login: 'hook-login-2' }), () => updateUser(other.user, { Email: 'hook-login-new@seed.test', EmailVerifiedAt: PROVED }));
      expect((await storedUser(other.ref.id)).EmailVerifiedAt?.toMillis()).to.eq(PROVED.toMillis());

      const own = await verifiedUser('hook-proves');
      await withHook(rewriting({ Email: 'hook-proves-new@seed.test', EmailVerifiedAt: AT }), () => updateUser(own.user, { Email: 'hook-asked-3@seed.test', EmailVerifiedAt: PROVED }));
      expect((await storedUser(own.ref.id)).EmailVerifiedAt?.toMillis()).to.eq(AT.getTime());
    });
  });

  // The invite redeem's mark: test/hooks/password-state.test.ts (UserPasswordStateHook).
});
