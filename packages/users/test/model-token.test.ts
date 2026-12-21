import { DI } from '@spinajs/di';
import { expect } from 'chai';

import { RBAC_USER_MODEL, USER_MODEL, User, userModel } from '../src/index.js';

class AppUser extends User {}

describe('user model token', () => {
  let previous: typeof User | null;

  beforeEach(() => {
    previous = DI.get<typeof User>(RBAC_USER_MODEL);
    DI.uncache(RBAC_USER_MODEL);
  });

  afterEach(() => {
    DI.uncache(RBAC_USER_MODEL);
    if (previous) {
      DI.register(previous).asValue(RBAC_USER_MODEL);
    }
  });

  it('wraps the string key, so a class registered under the string is read through the token', () => {
    DI.register(AppUser).asValue(RBAC_USER_MODEL, true);

    expect(USER_MODEL.key).to.eq(RBAC_USER_MODEL);
    expect(DI.get(USER_MODEL)).to.eq(AppUser);
    expect(userModel()).to.eq(AppUser);
  });

  it('falls back to User when nothing is registered', () => {
    expect(userModel()).to.eq(User);
  });
});
