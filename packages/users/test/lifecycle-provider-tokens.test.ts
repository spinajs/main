import { DI } from '@spinajs/di';
import { expect } from 'chai';
import { execFileSync } from 'node:child_process';
import * as sinon from 'sinon';
import { DefaultQueueService } from '@spinajs/queue';
import { AuthnEventListener, ProviderTokenStore } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { RecordingEventListener } from '@spinajs/authn-testing';
import type { MemoryProviderTokenStore } from '@spinajs/authn-testing';
import { SYSTEM, runWithPrincipal } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';

import type { User } from '../src/index.js';
import { ban, deactivate, deleteUser, revokeUserProviderTokens } from '../src/actions.js';
import { TEST_USER_UUID } from './migration/rbac.migration.js';
import { registerProviderTokenStore } from './support/provider-token-store.js';
import { bootUsersDb, registerUsersTestHost, seedUser, storedUser } from './support/users-db.js';

const ADMIN: Principal = Object.freeze({ type: 'user', id: TEST_USER_UUID, authenticated: true, source: 'session', attributes: Object.freeze({}) });

const ACTIONS = [
  ['ban', (id: number) => ban(id, 'spam'), 'users.ban', (u: User) => u.IsBanned],
  ['deactivate', (id: number) => deactivate(id), 'users.deactivate', (u: User) => !u.IsActive],
  ['deleteUser', (id: number) => deleteUser(id), 'users.delete', (u: User) => Boolean(u.DeletedAt)],
] as const;

describe('users: lifecycle actions remove provider tokens', function () {
  this.timeout(30000);

  let store: MemoryProviderTokenStore;
  let undoStore: () => void;
  const events = new RecordingEventListener();
  const listener = () => events;
  const removals = () => events.ofType('provider-token.remove');
  const providersOf = (ref: IdentityRef): string[] => [...store.rows.values()].filter((r) => r.identity.id === ref.id).map((r) => r.provider);

  async function seedWithTokens(login: string, ...providers: string[]) {
    const seeded = await seedUser({ login });
    for (const provider of providers) {
      await store.save({ identity: seeded.ref, provider, subject: 's', accessToken: 'AT-secret', accessTokenExpiresAt: null, refreshToken: 'RT-secret', scopes: [] });
    }
    return seeded;
  }

  before(() => {
    registerUsersTestHost();
    ({ store, undo: undoStore } = registerProviderTokenStore());
    DI.register(listener).as(AuthnEventListener);
  });

  after(() => {
    undoStore();
    DI.unregister(AuthnEventListener, listener);
  });

  beforeEach(async () => {
    // An audit built by an earlier suite does not know this suite's listener.
    DI.RootContainer.uncache('AuthnAudit');
    // The host drops the schemas registered at import, and with them the default of authn.audit.
    await bootUsersDb((config) => config.set('authn.audit', { listenerTimeoutMs: 2000 }));
    sinon.stub(DefaultQueueService.prototype, 'emit').resolves(undefined);
    events.clear();
  });

  afterEach(() => {
    sinon.restore();
    DI.clearCache();
  });

  for (const [name, run, reason, ended] of ACTIONS) {
    it(`${name} removes every provider token of the user and audits ${reason}, naming the caller`, async () => {
      const { user, ref } = await seedWithTokens(`ptok-${name}`, 'corp', 'google');
      const other = await seedWithTokens(`ptok-${name}-other`, 'corp');

      await runWithPrincipal(ADMIN, async () => run(user.Id));

      expect(providersOf(ref)).to.deep.eq([]);
      expect(providersOf(other.ref), 'another user keeps its tokens').to.deep.eq(['corp']);
      expect(removals()).to.have.length(1);
      expect(removals()[0]).to.deep.include({ outcome: 'success', reason, identity: ref, actor: { type: 'user', id: ADMIN.id }, data: { provider: '*', removed: 2 } });
      expect(JSON.stringify(events.all())).to.not.match(/AT-secret|RT-secret/);
    });

    it(`${name} of a user without provider tokens audits no removal`, async () => {
      const { user } = await seedUser({ login: `ptok-none-${name}` });

      await run(user.Id);

      expect(removals()).to.deep.eq([]);
    });

    it(`${name} propagates a store failure with its state stored, and revokeUserProviderTokens finishes it`, async () => {
      const { user, ref } = await seedWithTokens(`ptok-fail-${name}`, 'corp');
      const remove = sinon.stub(store, 'remove').callThrough();
      remove.onFirstCall().rejects(new Error('provider token store down'));

      await expect(run(user.Id)).to.be.rejectedWith('provider token store down');
      expect(ended(await storedUser(user.Uuid)), 'the account is out of use all the same').to.eq(true);
      expect(providersOf(ref)).to.deep.eq(['corp']);
      expect(removals()).to.deep.eq([]);

      // By numeric id: a soft-deleted row is still found.
      await revokeUserProviderTokens(user.Id, reason);

      expect(providersOf(ref)).to.deep.eq([]);
      expect(removals().map((e) => e.reason)).to.deep.eq([reason]);
    });
  }

  it('names SYSTEM as the actor, and nobody for an unattended caller', async () => {
    const bySystem = await seedWithTokens('ptok-system', 'corp');
    const unattended = await seedWithTokens('ptok-unattended', 'corp');

    await runWithPrincipal(SYSTEM, async () => ban(bySystem.user.Id));
    await ban(unattended.user.Id);

    expect(removals().map((e) => e.actor)).to.deep.eq([{ type: 'system', id: SYSTEM.id }, undefined]);
  });

  it('revokeUserProviderTokens of an unknown numeric id removes nothing', async () => {
    const remove = sinon.spy(store, 'remove');

    await revokeUserProviderTokens(987654, 'users.ban');

    expect(remove.called).to.eq(false);
  });

  it('importing @spinajs/users registers none of the services of the authn root (built package)', () => {
    const script = [
      "import { DI } from '@spinajs/di';",
      "await import('@spinajs/users');",
      "const registered = ['AuthnService', 'AuthnThrottle', 'MfaPolicy', 'CredentialChangeBus'].filter((name) => DI.RootContainer.hasRegistered(name));",
      "await import('@spinajs/authn');",
      "console.log('RESULT ' + JSON.stringify({ registered, withRoot: DI.RootContainer.hasRegistered('AuthnService') }));",
      'process.exit(0);',
    ].join('\n');

    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: process.cwd(), encoding: 'utf8', timeout: 60000 });

    const line = out.split(/\r?\n/).find((l) => l.startsWith('RESULT '));
    expect(JSON.parse(line!.slice('RESULT '.length))).to.deep.eq({ registered: [], withRoot: true });
  });

  it('without a registered ProviderTokenStore removes nothing and still bans', async () => {
    sinon.stub(DI.RootContainer, 'hasRegistered').callThrough().withArgs(ProviderTokenStore).returns(false);
    const { user, ref } = await seedWithTokens('ptok-no-store', 'corp');

    await ban(user.Id);

    expect(providersOf(ref)).to.deep.eq(['corp']);
    expect((await storedUser(user.Uuid)).IsBanned).to.eq(true);
  });
});
