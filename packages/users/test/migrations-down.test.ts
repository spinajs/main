import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { expect } from 'chai';

import { RBACInitial_2022_06_28_01_13_00, UsersAddressVerified_2026_10_21_00_00_00 } from '../src/index.js';
import { bootUsersDb, registerUsersTestHost } from './support/users-db.js';

describe('users migrations down()', function () {
  this.timeout(30000);

  before(() => registerUsersTestHost());

  it('rolls both migrations back and applies them again', async () => {
    await bootUsersDb();
    const driver = (await DI.resolve(Orm)).Connections.get('default')!;
    const initial = new RBACInitial_2022_06_28_01_13_00();
    const verified = new UsersAddressVerified_2026_10_21_00_00_00();
    const columns = async () => (await driver.schema().tableInfo('users')).map((c) => c.Name);

    await verified.down(driver);
    expect(await columns()).to.not.include('EmailVerifiedAt');

    await initial.down(driver);
    expect(await driver.schema().tableExists('users')).to.be.false;
    expect(await driver.schema().tableExists('users_metadata')).to.be.false;

    await initial.up(driver);
    await verified.up(driver);
    expect(await columns()).to.include('EmailVerifiedAt');
  });
});
