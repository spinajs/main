import { DI } from '@spinajs/di';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { DefaultQueueService } from '@spinajs/queue';

import { loadUserAsSystem } from '../src/index.js';
import { bootUsersDb, registerUsersTestHost, releaseUsersHost, seedUser, storedUser } from './support/users-db.js';

describe('loadUserAsSystem', function () {
  this.timeout(30000);

  before(() => registerUsersTestHost());

  beforeEach(async () => {
    await bootUsersDb();
    sinon.stub(DefaultQueueService.prototype, 'emit').resolves(undefined);
  });

  afterEach(() => {
    sinon.restore();
    releaseUsersHost();
    DI.clearCache();
  });

  it('reads the user with its metadata', async () => {
    const { user } = await seedUser({ login: 'loaded', email: 'loaded@spinajs.pl' });
    const u = await loadUserAsSystem(user.Uuid, 'test');
    expect(u?.Login).to.eq('loaded');
    expect(u?.Metadata.Populated).to.eq(true);
  });

  it('leaves the metadata out when asked', async () => {
    const { user } = await seedUser({ login: 'bare', email: 'bare@spinajs.pl' });
    expect((await loadUserAsSystem(user.Uuid, 'test', { metadata: false }))?.Metadata.Populated).to.not.eq(true);
  });

  it('finds a soft-deleted user only withDeleted', async () => {
    const { user } = await seedUser({ login: 'gone', email: 'gone@spinajs.pl' });
    await (await storedUser(user.Uuid)).destroy();
    expect(await loadUserAsSystem(user.Uuid, 'test')).to.eq(undefined);
    expect((await loadUserAsSystem(user.Uuid, 'test', { withDeleted: true }))?.Uuid).to.eq(user.Uuid);
  });

  it('is undefined for an unknown user and for a text that is no uuid', async () => {
    expect(await loadUserAsSystem('11111111-2222-4222-8222-333333333333', 'test')).to.eq(undefined);
    expect(await loadUserAsSystem('not-a-uuid', 'test')).to.eq(undefined);
  });
});
