import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { randomUUID } from 'node:crypto';

import { DI } from '@spinajs/di';
import { DefaultQueueService } from '@spinajs/queue';
import { PasswordService } from '@spinajs/authn/contracts';
import { UserMetadataBase } from '@spinajs/users';
import type { User } from '@spinajs/users';

import { UserMetadataController } from '../src/controllers/UserMetadataController.js';
import { startUsersHttpApp, stopUsersHttpApp } from './support/http-app.js';
import type { HttpClient, Res, UsersHttpApp } from './support/http-app.js';

/**
 * Regression tests for SR-01 and SR-02 (design §23.3, plan §3c SEC1).
 *
 * Every case replays an attack through the metadata routes of a running app, as the owner (users' `user` role, on
 * `/user/metadata`) or as an admin (users' `admin` role, on `/user/:uuid/metadata`), and must fail closed.
 */

/** Reserved `2fa:` keys; users has no constant for them. */
const TWO_FA_KEYS = { TOKEN: '2fa:token', OTP: '2fa:otp', ENABLED: '2fa:enabled' } as const;

const typeOf = (value: unknown) => (typeof value === 'boolean' ? 'boolean' : typeof value === 'number' ? 'number' : 'string');

/** The request body of a write: the DTO carries every value as a string, its Type says what it is. */
const dto = (Key: string, value: unknown) => ({ Key, Value: String(value), Type: typeOf(value) });

describe('SR-01 and SR-02: users-http metadata routes', function () {
  this.timeout(60000);

  let app: UsersHttpApp;
  let adminClient: HttpClient;

  before(async () => {
    sinon.stub(DefaultQueueService.prototype, 'emit').returns(Promise.resolve(undefined));
    app = await startUsersHttpApp({ controllers: [UserMetadataController] });
    adminClient = await app.signIn((await app.seedUser({ login: `sr-admin-${randomUUID()}`, roles: ['admin'] })).Uuid);
  });

  after(async () => {
    await stopUsersHttpApp();
    sinon.restore();
  });

  const newUser = (login = `u-${randomUUID()}`) => app.seedUser({ login, email: `${login}@spinajs.pl`, roles: ['user'] });

  const rowOf = (user: User, key: string) => UserMetadataBase.where({ user_id: user.Id, Key: key }).first() as Promise<UserMetadataBase | undefined>;
  const rowsOf = (user: User) => UserMetadataBase.where('user_id', user.Id) as unknown as Promise<UserMetadataBase[]>;
  const listed = (res: Res) => (res.body as { Key: string }[]).map((m) => m.Key);
  const ALL = `?pagination=${encodeURIComponent(JSON.stringify({ page: 0, limit: 1000 }))}`;

  /** The guard-free writer: a plain insert, as authn and the user actions write their state. */
  async function plant(user: User, key: string, value: unknown): Promise<UserMetadataBase> {
    const m = new UserMetadataBase();
    m.Key = key;
    m.Value = value;
    m.user_id = user.Id;
    await m.insert();
    return (await rowOf(user, key))!;
  }

  /** A signed-in owner whose reserved ban row says not banned: the account keeps its session, so the guard is what refuses. */
  async function unbannedOwner(): Promise<{ user: User; row: UserMetadataBase; client: HttpClient }> {
    const user = await newUser();
    const row = await plant(user, 'user:ban:is_banned', false);
    return { user, row, client: await app.signIn(user.Uuid) };
  }

  describe('replays of the attacks', () => {
    it("SR-01 admin reads another user's reset token", async () => {
      const victim = await newUser();
      // The public POST /auth/password/reset-request runs this action. authn-local keeps the secret in its own
      // store, so a reset token row is one another writer planted.
      const requested = await ((await DI.resolve(PasswordService)) as PasswordService).requestReset(victim.Email, { now: new Date(), purpose: 'request' });
      expect(requested.status).to.eq('accepted');
      expect(await rowOf(victim, 'user:pwd_reset:token'), 'the reset request writes no secret to the metadata').to.not.exist;
      const token = 'a-reset-token-worth-stealing';
      await plant(victim, 'user:pwd_reset:token', token);

      expect((await adminClient.get(`/user/${victim.Uuid}/metadata/user:pwd_reset:token`)).status).to.eq(404);

      const list = await adminClient.get(`/user/${victim.Uuid}/metadata${ALL}`);
      expect(list.status, list.text).to.eq(200);
      expect(listed(list).filter((k) => k.startsWith('user:pwd_reset:'))).to.deep.eq([]);
      expect(list.text).to.not.contain(token);
    });

    it('SR-01 owner reads own 2fa secret', async () => {
      const owner = await newUser();
      const secret = 'JBSWY3DPEHPK3PXP';
      await plant(owner, TWO_FA_KEYS.TOKEN, secret);
      await plant(owner, TWO_FA_KEYS.OTP, `otpauth://totp/SpinaJS:${owner.Email}?secret=${secret}&issuer=SpinaJS`);
      const client = await app.signIn(owner.Uuid);

      for (const key of [TWO_FA_KEYS.TOKEN, TWO_FA_KEYS.OTP]) {
        expect((await client.get(`/user/metadata/${key}`)).status, key).to.eq(404);
      }

      const page = await client.get(`/user/metadata${ALL}`);
      expect(page.status, page.text).to.eq(200);
      expect(listed(page).filter((k: string) => k.startsWith('2fa:'))).to.deep.eq([]);
      expect(page.text).to.not.contain(secret);
    });

    it('SR-02 2fa:enabled write by owner', async () => {
      const owner = await newUser();
      await plant(owner, TWO_FA_KEYS.ENABLED, true);
      const client = await app.signIn(owner.Uuid);

      expect((await client.post('/user/metadata', dto('2fa:enabled', false))).status).to.eq(400);
      expect((await client.post('/user/metadata', dto('2FA:Enabled', false))).status).to.eq(400);

      const row = await rowOf(owner, TWO_FA_KEYS.ENABLED);
      expect(row!.Value).to.eq(true);
      expect((await rowsOf(owner)).map((m) => m.Key)).to.deep.eq([TWO_FA_KEYS.ENABLED]);
    });

    it('SR-02 admin plants a known 2fa secret', async () => {
      const target = await newUser();

      expect((await adminClient.post(`/user/${target.Uuid}/metadata`, dto('2fa:token', 'KNOWNSECRETBASE32'))).status).to.eq(400);

      expect(await rowOf(target, '2fa:token')).to.not.exist;
    });

    it('SR-02 delete protected row by id', async () => {
      const target = await newUser();
      const secret = await plant(target, '2fa:token', 'JBSWY3DPEHPK3PXP');
      const ban = await plant(target, 'user:ban:is_banned', true);

      expect((await adminClient.del(`/user/${target.Uuid}/metadata/${secret.Id}`)).status).to.eq(404);
      // A banned owner's session is refused before the route runs.
      expect((await (await app.signIn(target.Uuid)).del(`/user/metadata/${ban.Id}`)).status).to.eq(401);
      // An owner who is not banned reaches the route, and the guard refuses the row.
      const lifted = await unbannedOwner();
      expect((await lifted.client.del(`/user/metadata/${lifted.row.Id}`)).status).to.eq(404);

      expect(await rowOf(target, '2fa:token')).to.exist;
      expect(await rowOf(target, 'user:ban:is_banned')).to.exist;
      expect(await rowOf(lifted.user, 'user:ban:is_banned')).to.exist;
    });

    it('SR-02 rename of a protected row by id', async () => {
      const target = await newUser();
      const ban = await plant(target, 'user:ban:is_banned', true);

      // renaming the row away from its reserved key lifts the ban just like deleting it
      expect((await (await app.signIn(target.Uuid)).patch(`/user/metadata/${ban.Id}`, dto('user:note', 'x'))).status).to.eq(401);
      expect((await adminClient.patch(`/user/${target.Uuid}/metadata/${ban.Id}`, dto('user:note', 'x'))).status).to.eq(404);
      const lifted = await unbannedOwner();
      expect((await lifted.client.patch(`/user/metadata/${lifted.row.Id}`, dto('user:note', 'x'))).status).to.eq(404);

      expect((await rowOf(target, 'user:ban:is_banned'))!.Value).to.eq(true);
      expect(await rowOf(target, 'user:note')).to.not.exist;
      expect(await rowOf(lifted.user, 'user:note')).to.not.exist;
    });
  });

  /** One key under each reserved prefix that the account security state uses, some with two. */
  const RESERVED_KEYS = ['2fa:token', '2fa:enabled', 'user:2fa:token', 'user:pwd_reset:token', 'user:pwd:reset', 'user:login:attempts', 'user:ban:is_banned', 'user:invite:pending'];

  for (const actor of ['owner', 'admin'] as const) {
    it(`every reserved key is closed to the ${actor}: a write of it, and a read, change or delete of its row`, async () => {
      const user = await newUser();
      const client = actor === 'owner' ? await app.signIn(user.Uuid) : adminClient;
      const base = actor === 'owner' ? '/user/metadata' : `/user/${user.Uuid}/metadata`;

      for (const key of RESERVED_KEYS) {
        expect((await client.post(base, dto(key, 'x'))).status, `write of ${key}`).to.eq(400);
      }
      expect(await rowsOf(user)).to.deep.eq([]);

      for (const key of RESERVED_KEYS) {
        const row = await plant(user, key, false);
        expect((await client.get(`${base}/${encodeURIComponent(key)}`)).status, `read of ${key}`).to.eq(404);
        expect((await client.patch(`${base}/${row.Id}`, dto('user:note', 'x'))).status, `change of ${key}`).to.eq(404);
        expect((await client.del(`${base}/${row.Id}`)).status, `delete of ${key}`).to.eq(404);
      }
      expect((await rowsOf(user)).map((m) => [m.Key, m.Value])).to.have.deep.members(RESERVED_KEYS.map((key) => [key, false]));
    });
  }
});
