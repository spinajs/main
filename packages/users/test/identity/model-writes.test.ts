import { DI } from '@spinajs/di';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { WriteObserver } from '@spinajs/orm';
import type { CaptureInterest, WriteStatement } from '@spinajs/orm';
import { DefaultQueueService } from '@spinajs/queue';
import type { ActionName, AfterContext } from '@spinajs/hooks';

import { deactivate, updateUser } from '../../src/actions.js';
import { User, UserAddressVerifier, UserPasswordStateHook } from '../../src/index.js';
import { bootUsersDb, registerUsersTestHost, releaseUsersHost, seedUser } from '../support/users-db.js';

const AT = new Date('2026-12-20T08:30:00.000Z');

/** Takes no capture; a write observer sees a statement only when it was built from a model. */
class RecordingObserver extends WriteObserver {
  public static readonly updates: object[] = [];

  public interest({ kind, query, model }: WriteStatement): CaptureInterest | undefined {
    if (kind === 'update' && model === User) RecordingObserver.updates.push(query.Value);
    return undefined;
  }

  public async observe(): Promise<void> {}
}

describe('the single-statement writes of the users row', function () {
  this.timeout(30000);

  before(() => {
    registerUsersTestHost();
    DI.register(RecordingObserver).as(WriteObserver);
  });

  after(() => {
    DI.RootContainer.Registry.unregister(RecordingObserver);
    DI.uncache(Array.ofType(WriteObserver));
  });

  beforeEach(async () => {
    await bootUsersDb();
    sinon.stub(DefaultQueueService.prototype, 'emit').resolves(undefined);
  });

  afterEach(() => {
    sinon.restore();
    releaseUsersHost();
    DI.clearCache();
  });

  /** The columns of every `users` update `work` ran that the model's observers saw. */
  async function observed(work: () => Promise<unknown>): Promise<string[]> {
    RecordingObserver.updates.length = 0;
    await work();
    return RecordingObserver.updates.map((value) => Object.keys(value).join());
  }

  it('the verified mark reaches the write observers of User', async () => {
    const { ref } = await seedUser({ login: 'observed-mark' });

    expect(await observed(() => new UserAddressVerifier().markVerified(ref, AT))).to.include('EmailVerifiedAt');
  });

  it('the cleared mark of a changed Email reaches them', async () => {
    const { user } = await seedUser({ login: 'observed-clear' });

    expect(await observed(() => updateUser(user, { Email: 'observed-clear-2@seed.test' }))).to.include('EmailVerifiedAt');
  });

  it('PasswordSetAt and the activation of an invited account reach them', async () => {
    const { ref } = await seedUser({ login: 'observed-invite', active: false, invitePending: true });
    const hook = await DI.resolve(UserPasswordStateHook);
    const redeemed = { action: 'authn.password.reset.redeem', input: { ctx: { now: AT, purpose: 'request' } }, output: { status: 'reset', purpose: 'invite', id: ref }, bag: new Map(), depth: 1 };

    expect(await observed(() => hook.after(redeemed as unknown as AfterContext<ActionName>))).to.include.members(['PasswordSetAt', 'IsActive', 'EmailVerifiedAt']);
  });

  it('a deactivation reaches them', async () => {
    const { user } = await seedUser({ login: 'observed-deactivate' });

    expect(await observed(() => deactivate(user))).to.include('IsActive');
  });
});
