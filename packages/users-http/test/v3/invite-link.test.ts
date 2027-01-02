import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';

import { DI } from '@spinajs/di';
import { ActionRefused } from '@spinajs/hooks';
import { Log, MemoryTarget } from '@spinajs/log';
import { DefaultQueueService } from '@spinajs/queue';
import { AuthnEventListener, AuthnThrottle, IdentityAddressChange, IdentityAddressVerifier, IdentityStore, PasswordCredentialStore, PasswordResetService, SecretStore, SessionIssuer } from '@spinajs/authn/contracts';
import { AUTHN_FAILURE_BODY } from '@spinajs/authn-http';
import { LocalPasswordResetService, PasswordMailer } from '@spinajs/authn-local';
import type { PasswordMail } from '@spinajs/authn-local';
import { DEFAULT_THROTTLE, FakeBackoffThrottle, MemorySecretStore, MemorySessionIssuer, RecordingEventListener } from '@spinajs/authn-testing';
import { createTestApp, disposeTestApps } from '@spinajs/testing';
import { USER_COMMON_METADATA, User, UserAddressChange, UserAddressVerifier, UserIdentityStore, UserPasswordStore } from '@spinajs/users';

import { Users } from '../../src/admin/controllers/Users/Users.js';
import { startUsersHttpApp, stopUsersHttpApp } from '../support/http-app.js';
import type { Res, RoleDefs, UsersHttpApp } from '../support/http-app.js';
import { TestPasswordResetService } from '../support/password-service.js';
import { ACCOUNT_PASSWORD, REAUTH_STRATEGIES } from '../support/reauth-strategy.js';
import { TOKEN_STRATEGY, bearerTokenOf } from '../support/token-strategy.js';

const HOUR_MS = 60 * 60 * 1000;
const MEMORY = 'UsersHttpInviteLink';
const NEW_PASSWORD = 'New-Password-2';

class RecordingMailer extends PasswordMailer {
  public readonly mails: PasswordMail[] = [];
  public async send(mail: PasswordMail): Promise<void> {
    this.mails.push(mail);
  }
}

/** The link, or the fields of a refusal. */
const answerOf = (res: Res) => res.body as { url: string; expiresAt: string; mailed: boolean; error?: string; code?: string };

/** `POST /users/:uuid/invite` over authn-local's inviteLink and the users stores; only secrets, sessions, throttle and mailer are fakes. */
describe('users-http v3: the invitation link of an account that waits for it', function () {
  this.timeout(120000);

  let app: UsersHttpApp;
  let emit: sinon.SinonStub;
  const perTest = sinon.createSandbox();
  let inviteLink: sinon.SinonStub<Parameters<PasswordResetService['inviteLink']>>;
  let service: LocalPasswordResetService;
  let inviter: User;
  let reader: User;
  let lowerAdmin: User;
  let seq = 0;
  const mailer = new RecordingMailer();
  const events = new RecordingEventListener();

  before(async () => {
    emit = sinon.stub(DefaultQueueService.prototype, 'emit').resolves(undefined);
    app = await startUsersHttpApp({
      controllers: [Users],
      roles: (shipped: RoleDefs): RoleDefs => ({
        ...shipped,
        member: {},
        inviter: { grants: ['users:read', 'users:update', 'users:credentials'] },
        reader: { grants: ['users:read', 'users:credentials'] },
        'lower-admin': { grants: ['users:read', 'users:update'] },
      }),
      config: { 'authn.strategies': [...REAUTH_STRATEGIES, TOKEN_STRATEGY] },
    });

    service = await serviceOf('https://app.test/set-password');

    inviter = await app.seedUser({ login: 'inviter', roles: ['inviter'] });
    reader = await app.seedUser({ login: 'reader', roles: ['reader'] });
    lowerAdmin = await app.seedUser({ login: 'lower-admin', roles: ['lower-admin'] });

    // Loggers are cached by name for the whole process: attach to the live ones rather than configure a target.
    for (const logger of Log.Loggers.values()) logger.addTarget({ name: MEMORY, type: 'MemoryTarget', limit: 100000 } as Parameters<typeof logger.addTarget>[0]);
  });

  beforeEach(() => {
    inviteLink = perTest.stub(TestPasswordResetService.prototype, 'inviteLink').callsFake((id, ctx, opts) => service.inviteLink(id, ctx, opts));
    mailer.mails.length = 0;
    events.clear();
    emit.resetHistory();
    (DI.get(MemoryTarget) as MemoryTarget | undefined)?.clear();
  });

  afterEach(() => perTest.restore());

  after(async () => {
    for (const logger of Log.Loggers.values()) await logger.removeTarget(MEMORY);
    await stopUsersHttpApp();
    await disposeTestApps();
    sinon.restore();
  });

  async function serviceOf(resetUrl: string): Promise<LocalPasswordResetService> {
    const local = await createTestApp({
      scope: 'child',
      bootstrap: false,
      config: { authn: { local: { reset: { url: resetUrl, revokeTokens: false }, mail: { delivery: 'InlineAuthnMailDispatcher' } } } },
      register: (c) => {
        // Built here, so they use the Orm of the http app.
        c.register(() => new UserIdentityStore()).as(IdentityStore);
        c.register(() => new UserPasswordStore()).as(PasswordCredentialStore);
        c.register(() => new UserAddressVerifier()).as(IdentityAddressVerifier);
        c.register(() => new UserAddressChange()).as(IdentityAddressChange);
        c.register(MemorySessionIssuer).as(SessionIssuer);
        c.register(() => new FakeBackoffThrottle(DEFAULT_THROTTLE)).as(AuthnThrottle);
        c.register(MemorySecretStore).as(SecretStore);
        c.register(() => mailer).as(PasswordMailer);
        c.register(() => events).as(AuthnEventListener);
        c.register(LocalPasswordResetService).as(PasswordResetService);
      },
    });
    return (await local.resolve<PasswordResetService>(PasswordResetService)) as LocalPasswordResetService;
  }
  const logLines = () => ((DI.get(MemoryTarget) as MemoryTarget | undefined)?.getRecords() ?? []).map((r) => JSON.stringify(r));
  const invited = (roles = ['member']) => app.seedUser({ login: `invited-${++seq}`, active: false, roles, metadata: { [USER_COMMON_METADATA.USER_INVITE_PENDING]: true } });
  const invite = async (by: User, uuid: string, body?: object): Promise<Res> => (await app.signIn(by.Uuid)).post(`/users/${uuid}/invite`, body);
  const issued = () => events.all().filter((e) => e.outcome === 'success');

  function refused(res: Res, status: number, error: string): void {
    expect(res.status, res.text).to.eq(status);
    expect(answerOf(res).error, res.text).to.eq(error);
    expect(res.text).to.not.contain('token=');
    expect(issued()).to.deep.eq([]);
  }

  it('answers the link once, uncached, and the link sets the first password', async () => {
    const t = await invited();

    const res = await invite(inviter, t.Uuid);

    expect(res.status, res.text).to.eq(200);
    expect(res.headers['cache-control']).to.eq('no-store');
    expect(Object.keys(answerOf(res)).sort()).to.deep.eq(['expiresAt', 'mailed', 'url']);
    expect(answerOf(res).mailed).to.eq(false);
    expect(Date.parse(answerOf(res).expiresAt)).to.be.greaterThan(Date.now());
    expect(mailer.mails).to.have.length(0);

    const link = new URL(answerOf(res).url);
    expect(link.origin + link.pathname).to.eq('https://app.test/set-password');
    expect(await service.redeemReset(link.searchParams.get('email')!, link.searchParams.get('token')!, NEW_PASSWORD, { now: new Date(), purpose: 'request' })).to.deep.eq({ status: 'reset', purpose: 'invite' });
  });

  it('with mail: true also mails the same link', async () => {
    const t = await invited();

    const res = await invite(inviter, t.Uuid, { mail: true });

    expect(res.status, res.text).to.eq(200);
    expect(answerOf(res).mailed).to.eq(true);
    expect(mailer.mails.map((m) => [m.to.email, m.link])).to.deep.eq([[t.Email, answerOf(res).url]]);
  });

  it('SR-09 audits the caller and its address, and puts the secret in no event, log line or queued job', async () => {
    const t = await invited();

    const res = await invite(inviter, t.Uuid);

    const secret = new URL(answerOf(res).url).searchParams.get('token')!;
    expect(issued()).to.have.length(1);
    expect(issued()[0]).to.deep.include({ type: 'password.reset.request', identity: { type: 'user', id: t.Uuid }, actor: { type: 'user', id: inviter.Uuid }, data: { purpose: 'invite', via: 'link', mailed: false } });
    expect(issued()[0].ip).to.be.a('string').and.not.eq('');
    const lines = logLines();
    expect(lines, 'nothing was logged at all').to.not.be.empty;
    expect(JSON.stringify([events.all(), emit.args, lines])).to.not.contain(secret);
  });

  it('refuses an account that does not wait for an invitation with one 400, whatever its state', async () => {
    const active = await app.seedUser({ login: `active-${++seq}`, roles: ['member'] });
    const switchedOff = await app.seedUser({ login: `off-${++seq}`, active: false, roles: ['member'] });

    const answers = [await invite(inviter, active.Uuid), await invite(inviter, switchedOff.Uuid)];

    for (const res of answers) {
      expect(res.status, res.text).to.eq(400);
      expect(res.text).to.contain('does not wait for an invitation');
    }
    expect(issued()).to.deep.eq([]);
  });

  it('answers 404 for a user that does not exist', async () => {
    const res = await invite(inviter, '99999999-9999-4999-8999-999999999999');
    expect(res.status, res.text).to.eq(404);
  });

  it('needs users:update', async () => {
    const res = await invite(reader, (await invited()).Uuid);
    expect(res.status, res.text).to.eq(403);
    expect(issued()).to.deep.eq([]);
  });

  it('needs what the admin password reset needs: users:credentials, no protected role on the target and more rights than it has', async () => {
    refused(await invite(lowerAdmin, (await invited()).Uuid), 403, 'forbidden');
    refused(await invite(inviter, (await invited(['admin'])).Uuid), 403, 'protected_role');
    refused(await invite(inviter, (await invited(['inviter'])).Uuid), 403, 'escalation');
  });

  it('needs fresh authentication, by a recent login or the password', async () => {
    const t = await invited();
    const stale = await app.signIn(inviter.Uuid, { authenticatedAt: new Date(Date.now() - HOUR_MS) });

    refused(await stale.post(`/users/${t.Uuid}/invite`, {}), 403, 'fresh_auth_required');
    const wrong = await stale.post(`/users/${t.Uuid}/invite`, { reauthPassword: `wrong-${ACCOUNT_PASSWORD}` });
    expect(wrong.status, wrong.text).to.eq(401);
    expect(wrong.body).to.deep.eq(JSON.parse(JSON.stringify(AUTHN_FAILURE_BODY)));
    expect(issued()).to.deep.eq([]);

    const res = await stale.post(`/users/${t.Uuid}/invite`, { reauthPassword: ACCOUNT_PASSWORD });
    expect(res.status, res.text).to.eq(200);
  });

  it('refuses a token caller', async () => {
    const t = await invited();
    refused(await app.anonymous().post(`/users/${t.Uuid}/invite`, {}, { Authorization: `Bearer ${bearerTokenOf(inviter.Uuid)}` }), 403, 'session_required');
  });

  it('answers a refusing authn.password.invite hook with 403 action_refused', async () => {
    const t = await invited();
    inviteLink.rejects(new ActionRefused('authn.password.invite', 'not-today'));

    const res = await invite(inviter, t.Uuid);

    refused(res, 403, 'action_refused');
    expect(answerOf(res).code).to.eq('not-today');
  });

  it('answers 500 and logs the config key when authn.local.reset.url is missing', async () => {
    const t = await invited();
    const unset = await serviceOf('');
    inviteLink.callsFake((id, ctx, opts) => unset.inviteLink(id, ctx, opts));

    const res = await invite(inviter, t.Uuid);

    expect(res.status, res.text).to.eq(500);
    expect(logLines().join('\n')).to.contain('authn.local.reset.url');
    expect(issued()).to.deep.eq([]);
  });

  it('is off (404) while no PasswordResetService is registered', async () => {
    const t = await invited();
    // The controller is a singleton that got its services at the boot.
    perTest.stub((await DI.resolve(Users)) as unknown as { Resets?: PasswordResetService }, 'Resets').value(undefined);
    refused(await invite(inviter, t.Uuid), 404, 'not_found');
  });
});
