import { DI } from '@spinajs/di';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import * as sinon from 'sinon';
import { InvalidArgument } from '@spinajs/exceptions';
import { ActionRefused } from '@spinajs/hooks';
import { DefaultQueueService } from '@spinajs/queue';
import { AddressVerificationService, IdentityAddressChange } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { ScriptedActionHook } from '@spinajs/authn-testing';

import { ban, deactivate, deleteUser, requestEmailChange, setUserMeta, updateUser } from '../../src/actions.js';
import { USER_COMMON_METADATA, User, UserAddressChange } from '../../src/index.js';
import { withHook } from '../hooks/support.js';
import { passwordCalls, resetPasswordCalls } from '../support/password-service.js';
import { bootUsersDb, registerUsersTestHost, releaseUsersHost, seedUser, storedUser } from '../support/users-db.js';

const AT = new Date('2026-12-16T09:15:00.000Z');
const NEW = 'new@spinajs.test';
const KEY = USER_COMMON_METADATA.USER_EMAIL_PENDING;

describe('users: a pending email change', function () {
  this.timeout(30000);

  before(() => registerUsersTestHost());

  beforeEach(async () => {
    await bootUsersDb();
    sinon.stub(DefaultQueueService.prototype, 'emit').resolves(undefined);
    resetPasswordCalls();
  });

  afterEach(() => {
    sinon.restore();
    releaseUsersHost();
    DI.clearCache();
  });

  const store = () => new UserAddressChange();
  const called = (method: string) => passwordCalls.filter((c) => c.method === method).map((c) => c.id);

  async function member(login: string) {
    const { ref } = await seedUser({ login, email: `${login}@spinajs.test` });
    return { ref, user: await storedUser(ref.id) };
  }

  async function asking(login: string, email = NEW) {
    const m = await member(login);
    await requestEmailChange(m.user, email);
    return { ref: m.ref, user: await storedUser(m.ref.id) };
  }

  describe('requestEmailChange', () => {
    it('keeps the address pending, leaves Email alone and asks authn-local for the link', async () => {
      const { ref, user } = await member('asks');

      expect(await requestEmailChange(user, NEW)).to.deep.eq({ status: 'pending', email: NEW });

      const now = await storedUser(ref.id);
      expect(now.Email).to.eq('asks@spinajs.test');
      expect(now.Metadata[KEY]).to.eq(NEW);
      expect(called('requestAddressChange')).to.deep.eq([ref]);
      expect(called('notifyAccountExists')).to.deep.eq([]);
    });

    for (const [title, prepare] of [
      ['as its Email', async () => (await seedUser({ login: 'holder', email: NEW })).ref],
      ['as its Login', async () => (await seedUser({ login: NEW, email: 'holder@spinajs.test' })).ref],
      ['in other letter case', async () => (await seedUser({ login: 'holder', email: NEW.toUpperCase() })).ref],
      [
        'though it is deleted',
        async () => {
          const { ref, user } = await seedUser({ login: 'holder', email: NEW });
          await user.destroy();
          return ref;
        },
      ],
    ] as const) {
      it(`answers alike for an address another account holds ${title}, keeps nothing pending and tells the holder`, async () => {
        const holder: IdentityRef = await prepare();
        const { ref, user } = await asking('asks-taken', 'earlier@spinajs.test');
        resetPasswordCalls();

        expect(await requestEmailChange(user, NEW)).to.deep.eq({ status: 'pending', email: NEW });

        expect(await store().pending(ref)).to.eq(null);
        expect(called('requestAddressChange')).to.deep.eq([ref]);
        expect(called('notifyAccountExists')).to.deep.eq([holder]);
      });
    }

    it('refuses the current address and a string that is no address', async () => {
      const { user } = await member('asks-bad');
      for (const email of [user.Email, 'no-address', '']) {
        expect(await requestEmailChange(user, email).catch((e: unknown) => e), email).to.be.instanceOf(InvalidArgument);
      }
      expect(called('requestAddressChange')).to.deep.eq([]);
    });

    it('a throttled request keeps what was pending before, and tells no holder', async () => {
      await seedUser({ login: 'holder', email: 'taken@spinajs.test' });
      const verification = await DI.resolve<AddressVerificationService>(AddressVerificationService);
      const throttled = { status: 'throttled', retryAfterSeconds: 60 } as const;
      const none = await member('throttled-none');
      const some = await asking('throttled-some', 'earlier@spinajs.test');
      sinon.stub(verification, 'requestAddressChange').resolves(throttled);

      for (const email of [NEW, 'taken@spinajs.test']) {
        expect(await requestEmailChange(none.user, email)).to.deep.eq(throttled);
        expect(await store().pending(none.ref), email).to.eq(null);
        expect(await requestEmailChange(some.user, email)).to.deep.eq(throttled);
        expect(await store().pending(some.ref), email).to.eq('earlier@spinajs.test');
      }
      expect(called('notifyAccountExists')).to.deep.eq([]);
    });

    for (const [title, email] of [
      ['a free address', NEW],
      ['an address another account holds', 'taken@spinajs.test'],
    ] as const) {
      it(`a throttled request for ${title} does not bring back a change that was ended meanwhile`, async () => {
        await seedUser({ login: 'holder', email: 'taken@spinajs.test' });
        const verification = await DI.resolve<AddressVerificationService>(AddressVerificationService);
        const { ref, user } = await asking('throttled-ended', 'earlier@spinajs.test');
        sinon.stub(verification, 'requestAddressChange').callsFake(async () => {
          await ban(await storedUser(ref.id), 'spam', 60);
          return { status: 'throttled', retryAfterSeconds: 60 };
        });

        await requestEmailChange(user, email);

        expect(await store().pending(ref)).to.eq(null);
        expect(await store().confirm(ref, 'earlier@spinajs.test', AT)).to.eq(false);
      });
    }

    it('a users.email.change hook can refuse it, and then nothing is stored or asked for', async () => {
      const { ref, user } = await member('asks-refused');
      const hook = new ScriptedActionHook();
      hook.refuse('users.email.change', 'not_today');

      const err = await withHook(hook, () => requestEmailChange(user, NEW)).catch((e: unknown) => e);

      expect(err).to.be.instanceOf(ActionRefused);
      expect(await store().pending(ref)).to.eq(null);
      expect(called('requestAddressChange')).to.deep.eq([]);
    });
  });

  describe('UserAddressChange', () => {
    it('is the registered IdentityAddressChange', async () => {
      expect(await DI.resolve(IdentityAddressChange)).to.be.instanceOf(UserAddressChange);
    });

    it('answers the pending address, and null for an unknown user or another identity type', async () => {
      const { ref } = await asking('pending');
      expect(await store().pending(ref)).to.eq(NEW);
      expect(await store().pending({ type: 'user', id: '00000000-0000-4000-8000-000000000000' })).to.eq(null);
      expect(await store().pending({ type: 'service', id: ref.id })).to.eq(null);
    });

    it('confirm moves the account to the pending address, verified, and ends the change', async () => {
      const { ref } = await asking('confirms');

      expect(await store().confirm(ref, NEW, AT)).to.eq(true);

      const now = await storedUser(ref.id);
      expect(now.Email).to.eq(NEW);
      expect(now.EmailVerifiedAt?.toMillis()).to.eq(AT.getTime());
      expect(await store().pending(ref)).to.eq(null);
      expect(await store().confirm(ref, NEW, AT), 'a second time').to.eq(false);
    });

    it('confirm refuses another address and changes nothing', async () => {
      const { ref, user } = await asking('confirms-other');
      expect(await store().confirm(ref, 'other@spinajs.test', AT)).to.eq(false);

      const now = await storedUser(ref.id);
      expect(now.Email).to.eq(user.Email);
      expect(await store().pending(ref)).to.eq(NEW);
    });

    for (const [title, taken] of [
      ['in the same spelling', NEW],
      ['in other letter case, which the unique index may not catch', NEW.toUpperCase()],
    ] as const) {
      it(`confirm refuses an address another account took meanwhile, ${title}, and ends the change`, async () => {
        const { ref, user } = await asking('confirms-late');
        await seedUser({ login: 'faster', email: taken });

        expect(await store().confirm(ref, NEW, AT)).to.eq(false);

        expect((await storedUser(ref.id)).Email).to.eq(user.Email);
        expect(await store().pending(ref)).to.eq(null);
      });
    }

    for (const [title, rewritten, verified] of [
      ['in another case and spacing stays verified', ` ${NEW.toUpperCase()} `, true],
      ['to another address is not', 'elsewhere@spinajs.test', false],
    ] as const) {
      it(`an address a users.update hook rewrites at the confirmation ${title}`, async () => {
        const { ref } = await asking('confirms-rewritten');
        const hook = new ScriptedActionHook();
        hook.tamper('users.update', (input) => {
          (input.data as Partial<User>).Email = rewritten;
        });

        expect(await withHook(hook, () => store().confirm(ref, NEW, AT))).to.eq(true);

        const now = await storedUser(ref.id);
        expect(now.Email).to.eq(rewritten);
        expect(now.EmailVerifiedAt?.toMillis()).to.eq(verified ? AT.getTime() : undefined);
      });
    }

    it('confirm answers false when a users.update hook refuses, and ends the change', async () => {
      const { ref, user } = await asking('confirms-refused');
      const hook = new ScriptedActionHook();
      hook.refuse('users.update', 'not_today');

      expect(await withHook(hook, () => store().confirm(ref, NEW, AT))).to.eq(false);

      expect((await storedUser(ref.id)).Email).to.eq(user.Email);
      expect(await store().pending(ref)).to.eq(null);
    });
  });

  for (const [title, act] of [
    ['a direct change of Email', (u: User) => updateUser(u, { Email: 'direct@spinajs.test' })],
    ['deactivate', (u: User) => deactivate(u)],
    ['ban', (u: User) => ban(u, 'spam', 60)],
    ['deleteUser', (u: User) => deleteUser(u)],
  ] as const) {
    it(`${title} ends a pending change`, async () => {
      const { user } = await asking('ends');
      await act(user);
      const rows = await User.query().Driver.select().from('users_metadata').where('user_id', user.Id).where('Key', KEY);
      expect(rows).to.deep.eq([]);
    });
  }

  it('an update of another column keeps it', async () => {
    const { ref, user } = await asking('keeps');
    await updateUser(user, { Login: 'keeps-2', RegisteredAt: DateTime.now() });
    expect(await store().pending(ref)).to.eq(NEW);
  });

  it('the key is reserved, and no dehydrated user shows it', async () => {
    const { user } = await asking('hidden');
    expect(await setUserMeta(user, KEY, 'mine@spinajs.test').catch((e: unknown) => e)).to.be.instanceOf(InvalidArgument);
    expect(JSON.stringify(user.dehydrateWithRelations())).to.not.contain(NEW);
  });
});
