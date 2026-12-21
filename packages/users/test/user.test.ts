import { Bootstrapper, DI } from '@spinajs/di';
import chaiAsPromised from 'chai-as-promised';
import * as chai from 'chai';
import { MetadataNotPopulated, User, UserMetadata, ban } from '../src/index.js';
import { expect } from 'chai';
import { Configuration } from '@spinajs/configuration';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { join, normalize, resolve } from 'path';
import { TestConfiguration } from './common.test.js';
import { DateTime } from 'luxon';

import './migration/rbac.migration.js';
import { TEST_USER_UUID, TEST_USER_UUID_2, TEST_USER_UUID_3 } from './migration/rbac.migration.js';
import { testHasher } from './support/hasher.js';

chai.use(chaiAsPromised);

function dir(path: string) {
  return resolve(normalize(join(process.cwd(), 'test', path)));
}

describe('User model tests', function () {
  this.timeout(15000);

  before(async () => {
    DI.register(TestConfiguration).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });

  beforeEach(async () => {
    const bootstrappers = await DI.resolve(Array.ofType(Bootstrapper));
    for (const b of bootstrappers) {
      await b.bootstrap();
    }

    await DI.resolve(Configuration, [null, null, [dir('./config')]]);
    await migrateTestDatabase();
  });

  afterEach(() => {
    DI.clearCache();
  });

  describe('Scope tests', () => {
    it('isActiveUser query scope should work', async () => {
      const user = await User.query().isActiveUser().first();
      expect(user).to.be.not.null;
    });

    it('checkIsBanned answers for the matched user only', async () => {
      // The migration bans the TEST_USER_UUID_3 account and no other.
      expect(await User.query().whereUuid(TEST_USER_UUID_3).checkIsBanned()).to.eq(true);
      expect(await User.query().whereUuid(TEST_USER_UUID).checkIsBanned()).to.eq(false);
    });

    it('whereEmail query scope should work', async () => {
      const user = await User.query().whereEmail('test@spinajs.pl').first();
      expect(user).to.be.not.null;
    });

    it('whereUser should look up the trimmed email', async () => {
      const user = await User.query().whereUser(' test@spinajs.pl ').first();
      expect(user?.Email).to.eq('test@spinajs.pl');
    });

    it('whereLogin query scope should work', async () => {
      const user = await User.query().whereLogin('test').first();
      expect(user).to.be.not.null;
    });

    it('getByLogin should work', async () => {
      const user = await User.getByLogin('test');
      expect(user).to.be.not.null;
    });

    it('getByEmail should work', async () => {
      const user = await User.getByEmail('test@spinajs.pl');
      expect(user).to.be.not.null;
    });

    it('getByUuid should work', async () => {
      const user = await User.getByUuid(TEST_USER_UUID);
      expect(user).to.be.not.null;
    });

    it('whereAnything should find a user by login', async () => {
      const user = await User.query().whereAnything('test').first();
      expect(user).to.be.not.null;
      expect((user as any).Login).to.eq('test');
    });

    it('whereAnything stays one condition beside the others of the query', async () => {
      const user = await User.query().whereAnything('test').firstOrFail();

      expect(await User.query().where('Id', user.Id + 1000).whereAnything('test').first()).to.eq(undefined);
      expect(await User.query().whereAnything('test').where('Id', user.Id + 1000).first()).to.eq(undefined);
    });

    it('whereAnything should find a user by email', async () => {
      const user = await User.query().whereAnything('test@spinajs.pl').first();
      expect(user).to.be.not.null;
    });

    it('whereAnything should find a user by id', async () => {
      const known = await User.query().whereLogin('test').firstOrFail();

      const user = await User.query().whereAnything(known.Id).first();
      expect(user).to.be.not.null;
      expect((user as any).Id).to.eq(known.Id);
    });

    it('whereAnything should find a user by a numeric id passed as string', async () => {
      const known = await User.query().whereLogin('test').firstOrFail();

      const user = await User.query().whereAnything(String(known.Id)).first();
      expect(user).to.be.not.null;
      expect((user as any).Id).to.eq(known.Id);
    });

    // Regression: the identifier was pushed through `_to_int()`, and
    // parseInt('9f8e7d6c-…') === 9 — so any uuid ( or login ) starting with a
    // digit was silently looked up as an Id and never found. About two thirds
    // of real uuid v4 values start with a digit.
    it('whereAnything should find a user by a uuid that starts with a digit', async () => {
      const uuid = '9f8e7d6c-1111-4111-8111-999999999999';

      await new User({
        Email: 'digit-uuid@spinajs.pl',
        Login: 'digit-uuid',
        Password: 'test',
        Uuid: uuid,
        IsActive: true,
      }).insert();

      const user = await User.query().whereAnything(uuid).first();

      expect(user, 'a uuid starting with a digit must not be treated as an id').to.be.not.null;
      expect((user as any).Login).to.eq('digit-uuid');
    });

    it('whereAnything should find a user by a login that starts with a digit', async () => {
      await new User({
        Email: 'digit-login@spinajs.pl',
        Login: '2fast4you',
        Password: 'test',
        Uuid: '11111111-2222-4222-8222-111111111111',
        IsActive: true,
      }).insert();

      const user = await User.query().whereAnything('2fast4you').first();

      expect(user).to.be.not.null;
      expect((user as any).Login).to.eq('2fast4you');
    });
  });

  describe('User metadata', () => {
    it('Should get metadata', async () => {
      const user = await User.where('Email', 'test@spinajs.pl').populate('Metadata').first();

      expect(user.Metadata).to.be.not.null;
      expect(user.Metadata['test:test']).to.be.eq('test');
      expect(user.Metadata.length).to.be.eq(1);

      expect(user.Metadata['test:test:second']).to.be.null;
    });

    it('Should add metadata by assign', async () => {
      const user = await User.getByEmail('test@spinajs.pl');
      user.Metadata['test_2:test'] = 'test';

      expect(user.Metadata['test_2:test']).to.be.eq('test');

      await user.Metadata.sync();

      const meta = await UserMetadata.where('Key', 'test_2:test').first();
      expect(meta).to.be.not.null;
    });

    it('Should remove specific metadata by assingn ', async () => {
      const user = await User.getByEmail('test@spinajs.pl');
      user.Metadata['test:test'] = 'test';
      user.Metadata['test:test'] = null;

      expect(user.Metadata['test:test']).to.be.null;

      await user.Metadata.sync();

      const meta = await UserMetadata.where('Key', 'test:test').first();
      expect(meta).to.be.undefined;
    });

    it('Should remove all meta in category by assign', async () => {
      const user = await User.getByEmail('test@spinajs.pl');

      user.Metadata['test:test'] = 'test';
      user.Metadata['test:test:second'] = 'test2';

      await user.Metadata.sync();

      user.Metadata['test:*'] = null;

      expect(user.Metadata.length).to.be.eq(0);

      await user.Metadata.sync();

      const meta = await UserMetadata.where('Key', 'like', '%test:test');
      expect(meta.length).to.be.eq(0);
    });

    it('Should update metadata', async () => {
      const user = await User.getByEmail('test@spinajs.pl');

      await user.Metadata.populate();

      user.Metadata['test:test'] = 'test11';

      await user.Metadata.sync();

      let meta = await UserMetadata.where('Key', 'test:test').first();
      expect(meta.Value).to.be.eq('test11');

      user.Metadata['test:test'] = 'test-2';
      await user.Metadata.sync();

      meta = await UserMetadata.where('Key', 'test:test').first();
      expect(meta.Value).to.be.eq('test-2');
    });

    it('Should update an existing key by assign on a relation that was not populated', async () => {
      const first = await User.getByEmail('test@spinajs.pl');
      first.Metadata['upsert:key'] = 'one';
      await first.Metadata.sync();

      const second = await User.getByEmail('test@spinajs.pl');
      second.Metadata['upsert:key'] = 'two';
      await second.Metadata.sync();

      const rows = await UserMetadata.where('Key', 'upsert:key');
      expect(rows.length).to.be.eq(1);
      expect(rows[0].Value).to.be.eq('two');
    });

    it('Should automatically convert meta value to number', async () => {
      const user = await User.getByEmail('test@spinajs.pl');
      user.Metadata['test:test'] = 1;

      await user.Metadata.sync();

      const meta = await UserMetadata.where('Key', 'test:test').first();
      expect(meta.Type).to.be.eq('number');
      expect(meta.Value).to.be.eq(1);
    });

    it('Should automatically convert meta value to json', async () => {
      const user = await User.getByEmail('test@spinajs.pl');
      user.Metadata['test:test'] = { Value: 1.0, Foo: 'sss' };

      await user.Metadata.sync();

      const meta = await UserMetadata.where('Key', 'test:test').first();
      expect(meta.Type).to.be.eq('json');
      expect(meta.Value).to.be.deep.eq({ Value: 1.0, Foo: 'sss' });
    });

    it('Should automatically convert meta value to boolean', async () => {
      const user = await User.getByEmail('test@spinajs.pl');
      user.Metadata['test:test'] = true;

      await user.Metadata.sync();

      const meta = await UserMetadata.where('Key', 'test:test').first();
      expect(meta.Type).to.be.eq('boolean');
      expect(meta.Value).to.be.eq(true);
    });

    it('Should automatically convert meta value to datetime', async () => {
      const user = await User.getByEmail('test@spinajs.pl');
      user.Metadata['test:test'] = DateTime.now();

      await user.Metadata.sync();
 
      const meta = await UserMetadata.where('Key', 'test:test').first();
      expect(meta.Type).to.be.eq('datetime');
      expect(meta.Value).to.be.instanceOf(DateTime);
    });

    it('Should filter metadata by key', async () => {
      const user = await User.where('Email', 'test@spinajs.pl').populate('Metadata').first();
      const meta = user.Metadata.filter((x) => x.Key === 'test:test');

      expect(meta.length).to.be.eq(1);
      expect(meta[0].Value).to.be.eq('test');
    });

    it('Should find metadata by key', async () => {
      const user = await User.where('Email', 'test@spinajs.pl').populate('Metadata').first();
      const meta = user.Metadata.find((x) => x.Key === 'test:test');

      expect(meta).to.be.not.undefined;
      expect(meta!.Value).to.be.eq('test');
    });
  });

  describe('Model tests', () => {
    it('Should get user by email', async () => {
      const user = await User.getByEmail('test@spinajs.pl');
      expect(user).to.be.not.undefined;

      const user2 = await User.getByEmail('test2@spinajs.pl');
      expect(user2).to.be.undefined;
    });

    it('Should get user by login', async () => {
      const user = await User.getByLogin('test');
      expect(user).to.be.not.undefined;
    });

    it('Should get user by uuid', async () => {
      const user = await User.getByUuid(TEST_USER_UUID);
      expect(user).to.be.not.undefined;
    });

    it('Should get user by id', async () => {
      const user = await User.get(1);
      expect(user).to.be.not.undefined;
    });

    it('Should throw if same email is used', async () => {

      const user = new User({
        Email: 'test@spinajs.pl',
        Login: 'tesssst',
        Password: await testHasher.hash('bbbb'),
        IsActive: true,
        Uuid: TEST_USER_UUID_2,
      });

      await expect(user.insert()).to.be.rejectedWith('SQLITE_CONSTRAINT: UNIQUE constraint failed: users.Email');
    });

    it('Should throw if same uuid is used', async () => {

      const user = new User({
        Email: 'tessssst@spinajs.pl',
        Login: 'tesw222ssst',
        Password: await testHasher.hash('bbbb'),
        IsActive: true,
        Uuid: TEST_USER_UUID,
      });

      await expect(user.insert()).to.be.rejectedWith('SQLITE_CONSTRAINT: UNIQUE constraint failed: users.Uuid');
    });

    it('Should throw if same login is used', async () => {

      const user = new User({
        Email: 'test-22222@spinajs.pl',
        Login: 'test',
        Password: await testHasher.hash('bbbb'),
        IsActive: true,
        Uuid: TEST_USER_UUID_2,
      });

      await expect(user.insert()).to.be.rejectedWith('SQLITE_CONSTRAINT: UNIQUE constraint failed: users.Login');
    });

    it('Should set soft delete date', async () => {
      const user = await User.get(1);
      expect(user.DeletedAt).to.be.null;
      await user.destroy();

      // Reads now filter `DeletedAt IS NULL` by default, so the soft-deleted row is
      // invisible to a plain get() — that is the point of the soft delete. `withDeleted()`
      // is the documented opt-out and the only way to observe the stamp.
      const user2 = await User.query().withDeleted().where('Id', 1).first();
      expect(user2).to.be.not.undefined;
      expect(user2.DeletedAt).to.be.not.null;
    });

    it('Should hide soft deleted rows from normal reads', async () => {
      const user = await User.get(1);
      await user.destroy();

      expect(await User.get(1)).to.be.undefined;
    });

    it('To json should hide password', async () => {
      const user = await User.get(1);

      expect(user.Password).to.be.not.null;
      expect(user.Password).to.be.not.undefined;

      expect(user.toJSON().Password).to.be.undefined;
    });
  });

  describe('canAct', () => {
    const stored = async (login: string, over: Partial<User> = {}): Promise<User> => {
      const u = new User({ Email: `${login}@spinajs.pl`, Login: login, Password: 'x', IsActive: true, ...over });
      await u.insert();
      return User.query().withDeleted().whereLogin(login).populate('Metadata').firstOrFail();
    };

    it('is true for an active user', async () => {
      expect((await stored('can-act')).canAct()).to.eq(true);
    });

    it('is false for an inactive, a deleted and a banned user', async () => {
      expect((await stored('cannot-inactive', { IsActive: false })).canAct()).to.eq(false);

      const gone = await stored('cannot-deleted');
      await gone.destroy();
      expect((await User.query().withDeleted().whereLogin('cannot-deleted').populate('Metadata').firstOrFail()).canAct()).to.eq(false);

      const banned = await stored('cannot-banned');
      expect(banned.canAct()).to.eq(true);
      await ban(banned, 'spam', 3600);
      expect(banned.canAct()).to.eq(false);
    });

    it('refuses to answer for a user read without its metadata, where the ban is', async () => {
      await stored('no-metadata');
      const bare = await User.query().whereLogin('no-metadata').firstOrFail();
      expect(() => bare.canAct()).to.throw(MetadataNotPopulated);
    });

    it('answers false without metadata for a deleted and an inactive user', async () => {
      await stored('bare-inactive', { IsActive: false });
      const inactive = await User.query().whereLogin('bare-inactive').firstOrFail();
      expect(inactive.Metadata.Populated).to.eq(false);
      expect(inactive.canAct()).to.eq(false);

      await (await stored('bare-deleted')).destroy();
      const deleted = await User.query().withDeleted().whereLogin('bare-deleted').firstOrFail();
      expect(deleted.Metadata.Populated).to.eq(false);
      expect(deleted.canAct()).to.eq(false);
    });
  });
});
