import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import * as sinon from 'sinon';
import { Bootstrapper, DI } from '@spinajs/di';
import { Cli } from '@spinajs/cli';
import { SessionIssuer, TokenService } from '@spinajs/authn/contracts';
import { Log } from '@spinajs/log';
import { Configuration } from '@spinajs/configuration';
import { Orm, OrmNotFoundException, PendingMigrationsException } from '@spinajs/orm';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { DefaultQueueService } from '@spinajs/queue';
import { join, normalize, resolve } from 'path';

import { User, USER_COMMON_METADATA, UserIdentityStore, UserPasswordStore, getUser } from '../src/index.js';
import { ActivateUser } from '../src/cli/ActivateUser.js';
import { DeleteUser } from '../src/cli/DeleteUser.js';
import { FindUser } from '../src/cli/FindUser.js';
import { BanUser } from '../src/cli/BanUser.js';
import { CreateUser } from '../src/cli/CreateUser.js';
import { SYSTEM } from '@spinajs/authz';
import { PasswordService } from '@spinajs/authn/contracts';
import { Argon2PasswordHasher, LocalPasswordPolicy, LocalPasswordService, PasswordMailer } from '@spinajs/authn-local';
import type { PasswordMail } from '@spinajs/authn-local';
import { DEFAULT_THROTTLE, FakeBackoffThrottle, MemorySecretStore, MemorySessionIssuer } from '@spinajs/authn-testing';
import { globalRolesOf, registerAuthzHost, rootAuthz } from './support/authz-host.js';
import { TestConfiguration } from './common.test.js';
import { migrateUpFirst, removeDatabaseFiles, useDatabaseFiles } from './support/users-db.js';
import './migration/rbac.migration.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

function dir(path: string) {
  return resolve(normalize(join(process.cwd(), 'test', path)));
}

class RecordingMailer extends PasswordMailer {
  public readonly mails: PasswordMail[] = [];
  public async send(mail: PasswordMail): Promise<void> {
    this.mails.push(mail);
  }
}

/**
 * The cli resolves only the command it runs, and nothing resolves the Orm for it - unlike every
 * other test here, these deliberately never call `DI.resolve(Orm)` themselves. A command that
 * does not bring the Orm up runs against bare models, whose statics throw an OrmException naming the model. The database is
 * migrated by a migrate-up run of its own first, as a deploy does, and the command's boot checks it.
 */
describe('rbac cli commands', function () {
  this.timeout(15000);

  before(() => {
    DI.register(TestConfiguration).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
    registerAuthzHost();
  });

  beforeEach(async () => {
    sinon.stub(DefaultQueueService.prototype, 'emit').returns(Promise.resolve(undefined));

    for (const b of await DI.resolve(Array.ofType(Bootstrapper))) {
      await b.bootstrap();
    }

    useDatabaseFiles(await DI.resolve(Configuration, [null, null, [dir('./config')]]));
  });

  afterEach(async () => {
    sinon.restore();
    await DI.get(Orm)?.dispose();
    DI.clearCache();
  });

  after(() => {
    removeDatabaseFiles();
  });

  it('rbac:user-find refuses an unmigrated database and names migrate-up', async () => {
    await expect(DI.resolve(FindUser)).to.be.rejectedWith(PendingMigrationsException, /npx spinajs migrate-up/);
  });

  describe('after migrate-up', () => {
    beforeEach(async () => {
      await migrateUpFirst();
    });

    it('rbac:user-find brings the Orm up and reports the user', async () => {
      const cmd = await DI.resolve(FindUser);
      const info = sinon.spy((cmd as unknown as { Log: { info: (m: string) => void } }).Log, 'info');

      await cmd.execute({ identifier: 'test@spinajs.pl' });

      expect(info.calledOnce).to.eq(true);
      expect(info.firstCall.args[0]).to.contain('test@spinajs.pl');
    });

    it('rbac:user-create grants its roles through AuthzAdmin as SYSTEM, under runAs(SYSTEM, cli)', async () => {
      const cmd = await DI.resolve(CreateUser);
      const runAs = sinon.spy(await rootAuthz(), 'runAs');

      await cmd.execute({ email: 'cli@spinajs.pl', login: 'cli', roles: 'user,editor', password: 'passw0rd123' });

      // The command's own run as SYSTEM comes first; UserLifecycleMailHook reads the recipient of the created mail in its own.
      expect(runAs.firstCall.args.slice(0, 2)).to.deep.eq([SYSTEM, 'cli']);
      expect(runAs.args.map((a) => a[1])).to.deep.eq(['cli', 'lifecycle-mail']);
      const user = await User.query().whereLogin('cli').firstOrFail();
      expect(await globalRolesOf(user.Uuid)).to.have.members(['user', 'editor']);
    });

    it('rbac:user-create rejects for a refused role and creates nothing', async () => {
      const cmd = await DI.resolve(CreateUser);

      await expect(cmd.execute({ email: 'cli-bad@spinajs.pl', login: 'cli-bad', roles: 'not-a-role', password: 'passw0rd123' })).to.be.rejectedWith(/not-a-role/);

      expect(await User.query().whereLogin('cli-bad').first()).to.not.exist;
    });

    it('rbac:user-create ends after an inline invite is sent, because the bin exits next', async () => {
      const mailer = new RecordingMailer();
      const service = new LocalPasswordService({
        identities: new UserIdentityStore(),
        passwords: new UserPasswordStore(),
        sessions: new MemorySessionIssuer(),
        throttle: new FakeBackoffThrottle(DEFAULT_THROTTLE),
        tokens: null,
        secrets: new MemorySecretStore(),
        mailer,
        listeners: [],
        hasher: new Argon2PasswordHasher({}),
        policy: new LocalPasswordPolicy({}),
      });
      const passwords = () => service;
      DI.register(passwords).as(PasswordService);
      DI.uncache(PasswordService);
      try {
        await (await DI.resolve(CreateUser)).execute({ email: 'invited@spinajs.pl', login: 'invited', roles: 'user' });

        expect(mailer.mails.map((m) => m.to.email)).to.deep.eq(['invited@spinajs.pl']);
      } finally {
        DI.unregister(PasswordService, passwords);
        DI.uncache(PasswordService);
      }
    });

    describe('a command line', () => {
      /** Runs `spinajs <args>` without the work of the command, and answers what its `execute` got. */
      async function runLine(command: typeof BanUser | typeof ActivateUser, ...args: string[]): Promise<unknown[]> {
        const execute = sinon.stub(command.prototype as BanUser, 'execute').resolves();
        sinon.stub(command.prototype, 'resolve').resolves();
        const argv = () => ['node', 'spinajs', ...args];
        DI.get(Configuration)!.set('system.dirs.cli', [dir('../src/cli')]);
        DI.register(argv).as('__cli_argv_provider__');
        try {
          await DI.resolve(Cli);
          return execute.firstCall.args;
        } finally {
          DI.unregister('__cli_argv_provider__', argv);
        }
      }

      it('rbac:user-ban bans on true and unbans on false', async () => {
        expect((await runLine(BanUser, 'rbac:user-ban', 'ada', 'true', '90', 'spam')).slice(0, 4)).to.deep.eq(['ada', true, 90, 'spam']);
        sinon.restore();
        DI.uncache(Cli);
        expect((await runLine(BanUser, 'rbac:user-ban', 'ada', 'false')).slice(0, 3)).to.deep.eq(['ada', false, 1440]);
      });

      it('rbac:user-activate takes true or false and refuses another word', async () => {
        for (const [word, active] of [['true', true], ['false', false]] as const) {
          expect((await runLine(ActivateUser, 'rbac:user-activate', 'ada', word)).slice(0, 2)).to.deep.eq(['ada', active]);
          sinon.restore();
          DI.uncache(Cli);
        }
        await expect(runLine(ActivateUser, 'rbac:user-activate', 'ada', 'yes')).to.be.rejectedWith(/Allowed choices are true, false/);
      });

      for (const [line, message] of [
        [['ada', 'yes'], /Allowed choices are true, false/],
        [['ada', 'true', '2h'], /whole number of minutes/],
        [['ada', 'true', '0'], /whole number of minutes/],
      ] as const) {
        it(`rbac:user-ban ${line.join(' ')} is refused`, async () => {
          await expect(runLine(BanUser, 'rbac:user-ban', ...line)).to.be.rejectedWith(message);
        });
      }
    });

    it('rbac:user-ban takes the duration in minutes', async () => {
      const cmd = await DI.resolve(BanUser);

      await cmd.execute('test@spinajs.pl', true, 60, 'reason');

      const user = await getUser('test@spinajs.pl');
      expect(user.Metadata[USER_COMMON_METADATA.USER_BAN_DURATION]).to.eq(3600);
    });

    describe('in a process without SessionIssuer and TokenService', () => {
      let warn: sinon.SinonSpy;

      beforeEach(() => {
        // Other test files register both for the rest of the mocha process.
        const registered = sinon.stub(DI.RootContainer, 'hasRegistered').callThrough();
        registered.withArgs(SessionIssuer).returns(false);
        registered.withArgs(TokenService).returns(false);
        warn = sinon.spy(DI.resolve(Log, ['rbac']), 'warn');
      });

      const ending: [string, () => Promise<void>][] = [
        ['rbac:user-ban', async () => (await DI.resolve(BanUser)).execute('test@spinajs.pl', true, 60, 'reason')],
        ['rbac:user-activate', async () => (await DI.resolve(ActivateUser)).execute('test@spinajs.pl', false)],
        ['rbac:user-delete', async () => (await DI.resolve(DeleteUser)).execute('test@spinajs.pl')],
      ];

      for (const [name, run] of ending) {
        it(`${name} warns what it did not end when authn-session and authn-token are installed`, async () => {
          DI.get(Configuration)!.set('authn.token.generation.service', 'SecureRandomTokenProvider');

          await run();

          expect(warn.args.map(([data]) => (data as { what: string }).what)).to.deep.eq(['sessions', 'tokens']);
        });
      }

      it('rbac:user-ban does not warn an application without them', async () => {
        DI.get(Configuration)!.set('authn.session.service', undefined);

        await (await DI.resolve(BanUser)).execute('test@spinajs.pl', true, 60, 'reason');

        expect(warn.called).to.eq(false);
      });
    });

    const unknown = 'nobody@spinajs.pl';
    const failing: [string, () => Promise<void>][] = [
      ['rbac:user-find', async () => (await DI.resolve(FindUser)).execute({ identifier: unknown })],
      ['rbac:user-activate', async () => (await DI.resolve(ActivateUser)).execute(unknown, true)],
      ['rbac:user-ban', async () => (await DI.resolve(BanUser)).execute(unknown, true, 60, 'reason')],
      ['rbac:user-delete', async () => (await DI.resolve(DeleteUser)).execute(unknown)],
    ];

    for (const [name, run] of failing) {
      it(`${name} rejects for an unknown user`, async () => {
        await expect(run()).to.be.rejectedWith(OrmNotFoundException);
      });
    }
  });
});
