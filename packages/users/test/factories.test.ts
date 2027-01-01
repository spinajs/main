import { DI } from '@spinajs/di';
import chaiAsPromised from 'chai-as-promised';
import * as chai from 'chai';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { InvalidArgument } from '@spinajs/exceptions';
import { DefaultQueueService } from '@spinajs/queue';

import { SYSTEM_LOGIN, User, isReservedLogin } from '../src/index.js';
import { assertUserUnique, create } from '../src/actions.js';
import { bootUsersDb, registerUsersTestHost } from './support/users-db.js';

chai.use(chaiAsPromised);

describe('users bootstrap: reserved logins', function () {
  this.timeout(30000);

  before(registerUsersTestHost);

  beforeEach(async () => {
    sinon.stub(DefaultQueueService.prototype, 'emit').returns(Promise.resolve(undefined));

    await bootUsersDb();
  });

  afterEach(() => {
    sinon.restore();
    DI.clearCache();
  });

  describe('reserved logins', () => {
    for (const login of [SYSTEM_LOGIN, '__anything__']) {
      it(`create() refuses the login ${login}`, async () => {
        const err = await create({ Email: `${login.replace(/_/g, 'x')}@spinajs.pl`, Login: login, Password: 'passw0rd123' }).then(
          () => undefined,
          (e: unknown) => e,
        );

        expect(err).to.be.instanceOf(InvalidArgument);
        expect((err as InvalidArgument).fieldName).to.eq('login');
        expect(await User.query().withDeleted().whereLogin(login).first()).to.not.exist;
      });
    }

    for (const login of [SYSTEM_LOGIN, '＿＿system＿＿']) {
      it(`assertUserUnique refuses the login ${login}, so a rename cannot take it`, async () => {
        const err = await assertUserUnique(login, undefined, 1).then(
          () => undefined,
          (e: unknown) => e,
        );

        expect(err).to.be.instanceOf(InvalidArgument);
        expect((err as InvalidArgument).fieldName).to.eq('login');
      });
    }

    it('counts a full-width underscore as an underscore', () => {
      expect(isReservedLogin('＿＿system＿＿')).to.eq(true);
      expect(isReservedLogin('_system_')).to.eq(false);
    });
  });
});
