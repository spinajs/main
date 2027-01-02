import 'mocha';
import { expect } from 'chai';
import { Readable } from 'node:stream';
import { AsyncService, Autoinject, NewInstance } from '@spinajs/di';
import { META_ARGUMENT, META_COMMAND, META_OPTION } from '@spinajs/cli';
import type { IArgument, ICommand, IOption } from '@spinajs/cli';
import { InvalidArgument } from '@spinajs/exceptions';
import { renderTemplate } from '@spinajs/log';
import { AuthnThrottle, IdentityStore, PasswordCredentialStore, SessionIssuer } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { FakeIdentityStore, MemoryPasswordCredentialStore, MemorySessionIssuer, ScriptedActionHook } from '@spinajs/authn-testing';
import { disposeTestApps } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { EXPIRED_PASSWORD_MARKER, PasswordHasher } from '../src/hasher.js';
import { ExpirePasswords } from '../src/cli/ExpirePasswords.js';
import { SetUserPassword } from '../src/cli/SetUserPassword.js';
import { MapAgeSource, RecordingBackoffThrottle, rejection } from './support/fakes.js';
import { localApp } from './support/local-app.js';
import { LOGIN, OLD, setup } from './support/setup.js';

const DAY = 86_400_000;

describe('authn-local cli commands', function () {
  this.timeout(60_000);

  afterEach(disposeTestApps);

  describe('authn:password-expire', () => {
    async function expiring() {
      const ages = new MapAgeSource();
      const x = await setup({ ages, local: { expiration: { enabled: true, maxAgeDays: 10 } } });
      const hash = await x.hasher.hash(OLD);
      const withPassword = async (login: string, days: number) => {
        const id = x.identities.add({ login, email: login });
        await x.passwords.set(id, hash);
        ages.setAt.set(id, new Date(Date.now() - days * DAY));
        return id;
      };
      return { ...x, hash, withPassword, command: await x.app.resolve(ExpirePasswords) };
    }

    it('runs the expiration job with authn.local.expiration from the config', async () => {
      const x = await expiring();
      const stale = await x.withPassword('stale@example.com', 11);
      const recent = await x.withPassword('recent@example.com', 9);

      await x.command.execute();

      expect(await x.passwords.get(stale)).to.equal(EXPIRED_PASSWORD_MARKER);
      expect(await x.passwords.get(recent)).to.equal(x.hash);
      expect(x.mailer.mails.map((m) => m.identity)).to.deep.equal([stale]);
      expect(process.exitCode).to.equal(undefined);
    });

    it('sets a non-zero exit code when a password could not be expired, after it expired the others', async () => {
      const x = await expiring();
      const broken = await x.withPassword('broken@example.com', 11);
      const stale = await x.withPassword('stale@example.com', 11);
      const revokeAll = x.sessions.revokeAll.bind(x.sessions);
      x.sessions.revokeAll = async (id, opts) => {
        if (id.id === broken.id) throw new Error('store down');
        return revokeAll(id, opts);
      };

      try {
        await x.command.execute();
        expect(process.exitCode).to.equal(1);
      } finally {
        process.exitCode = undefined;
      }
      expect(await x.passwords.get(broken)).to.equal(x.hash);
      expect(await x.passwords.get(stale)).to.equal(EXPIRED_PASSWORD_MARKER);
    });
  });

  describe('authn:password (D17)', () => {
    @NewInstance()
    class ScriptedSetUserPassword extends SetUserPassword {
      public readonly printed: string[] = [];
      public readonly prompted: string[] = [];
      public readonly logged: string[] = [];
      constructor(
        private readonly stdin: readonly (string | Buffer)[] = [],
        private readonly tty = false,
      ) {
        super();
        // A fields call is recorded rendered and with its fields, so a leak into either shows.
        const record = (...args: unknown[]) => {
          const [first, template, ...rest] = args;
          const fieldsCall = first !== null && typeof first === 'object' && typeof template === 'string';
          this.logged.push((fieldsCall ? [renderTemplate(template, first as Record<string, unknown>), JSON.stringify(first), ...rest] : args).map(String).join(' '));
        };
        // The @Logger getter lives on the prototype; an own property shadows it.
        Object.defineProperty(this, 'Log', { value: { error: record, success: record, info: record, warn: record, debug: record, trace: record } });
      }
      protected input(): NodeJS.ReadableStream {
        const stream = Readable.from(this.stdin);
        return Object.assign(stream, { isTTY: this.tty });
      }
      protected print(text: string): void {
        this.printed.push(text);
      }
      protected prompt(text: string): void {
        this.prompted.push(text);
      }
    }

    /** Built by DI, as the cli builds the command it runs. */
    const scripted = (app: TestApp, stdin: readonly (string | Buffer)[], tty = false) => app.container.resolve(ScriptedSetUserPassword, [stdin, tty]);

    it('takes the login as its only argument, no password argument, and refuses excess arguments', () => {
      const args = Reflect.getMetadata(META_ARGUMENT, SetUserPassword) as IArgument[];
      const opts = Reflect.getMetadata(META_OPTION, SetUserPassword) as IOption[];
      const command = Reflect.getMetadata(META_COMMAND, SetUserPassword) as ICommand;
      expect(args.map((a) => a.name)).to.deep.equal(['login']);
      expect(opts.map((o) => o.flags)).to.deep.equal(['-g, --generate']);
      expect(command.nameAndArgs).to.equal('authn:password');
      expect(command.allowExcessArguments).to.equal(false);
    });

    it('sets the first stdin line, untrimmed, through PasswordService.set with the cli actor', async () => {
      const x = await setup({ password: OLD });
      const command = await scripted(x.app, ['  Typed-', 'Password-9 \r\nsecond line\n']);
      await command.execute(LOGIN, {});

      const stored = await x.passwords.get(x.alice);
      expect(await x.hasher.verify(stored, '  Typed-Password-9 ')).to.equal(true);
      expect(await x.hasher.verify(stored, 'Typed-Password-9')).to.equal(false);
      expect(await x.hasher.verify(stored, OLD)).to.equal(false);
      expect(command.printed).to.deep.equal([]);
      expect(command.prompted).to.deep.equal([]);
      expect(command.logged).to.have.length(1);
      expect(command.logged.join('\n')).to.not.contain('Typed-Password-9');
      const [e] = x.events.ofType('password.change');
      expect(e.identity).to.deep.equal(x.alice);
      expect(e.actor).to.deep.equal({ type: 'system', id: 'cli' });
      expect(e.data).to.deep.equal({ cause: 'set' });
    });

    it('prompts on stderr when stdin is a terminal', async () => {
      const x = await setup({ password: OLD });
      const command = await scripted(x.app, ['Typed-Password-8\n'], true);
      await command.execute(LOGIN, {});
      expect(command.prompted).to.have.length(1);
      expect(command.prompted[0]).to.contain('--generate');
      expect(await x.hasher.verify(await x.passwords.get(x.alice), 'Typed-Password-8')).to.equal(true);
    });

    it('decodes a character split across stdin chunks', async () => {
      const x = await setup({ password: OLD });
      const bytes = Buffer.from('Zażółć-Gęślą-1\n', 'utf8');
      await (await scripted(x.app, [bytes.subarray(0, 3), bytes.subarray(3)])).execute(LOGIN, {});
      expect(await x.hasher.verify(await x.passwords.get(x.alice), 'Zażółć-Gęślą-1')).to.equal(true);
    });

    it('with --generate prints a generated password once, which passes check and verifies, and never logs it', async () => {
      const x = await setup({ password: OLD });
      const command = await scripted(x.app, ['ignored-Stdin-1\n']);
      await command.execute(LOGIN, { generate: true });

      expect(command.printed).to.have.length(1);
      const stored = await x.passwords.get(x.alice);
      const generated = command.printed[0].trim().split(/\s+/).pop()!;
      expect(generated).to.have.length(16);
      expect(await x.service.check(generated)).to.deep.equal([]);
      expect(await x.hasher.verify(stored, generated)).to.equal(true);
      expect(await x.hasher.verify(stored, 'ignored-Stdin-1')).to.equal(false);
      expect(command.logged).to.have.length(1);
      expect(command.logged.join('\n')).to.not.contain(generated);
    });

    it('a policy violation fails the command, leaves the stored hash unchanged and never echoes the password', async () => {
      const x = await setup({ password: OLD });
      const command = await scripted(x.app, ['Short-7\n']);
      const error = await rejection(command.execute(LOGIN, {}));
      expect(error).to.be.instanceOf(InvalidArgument);
      expect(error.message).to.contain('too_short');
      expect(x.passwords.sets).to.have.length(0);
      expect(command.logged).to.have.length(1);
      expect(command.logged[0]).to.contain('too_short');
      expect([...command.printed, ...command.logged, error.message].join('\n')).to.not.contain('Short-7');
    });

    it('a refusal by an action hook fails the command, names its code and prints no generated password', async () => {
      const hook = new ScriptedActionHook();
      hook.refuse('authn.password.set', 'change_freeze');
      const x = await setup({ password: OLD, hook });
      const command = await scripted(x.app, []);
      const error = await rejection(command.execute(LOGIN, { generate: true }));
      expect(error).to.be.instanceOf(InvalidArgument);
      expect(error.message).to.contain('change_freeze');
      expect(command.printed).to.deep.equal([]);
      expect(command.logged).to.have.length(1);
      expect(command.logged[0]).to.contain('change_freeze');
    });

    it("authn:password brings the identity store's backend up before the lookup", async () => {
      const order: string[] = [];
      const id: IdentityRef = { type: 'user', id: 'kate' };

      class BootBackend extends AsyncService {
        public booted = false;
        public async resolve(): Promise<void> {
          await new Promise((resolve) => setTimeout(resolve, 5));
          this.booted = true;
        }
      }

      class BootingIdentityStore extends FakeIdentityStore {
        @Autoinject(BootBackend)
        protected backend: BootBackend;

        public async findByLogin(login: string) {
          order.push(this.backend.booted ? 'lookup after boot' : 'lookup before boot');
          return login === 'kate@example.com' ? id : null;
        }
      }

      const passwords = new MemoryPasswordCredentialStore();
      // Not `setup()`, which builds the services, and with them the store, before the command runs.
      const { app } = await localApp({}, (c) => {
        c.register(() => passwords).as(PasswordCredentialStore);
        c.register(MemorySessionIssuer).as(SessionIssuer);
        c.register(RecordingBackoffThrottle).as(AuthnThrottle);
        c.register(BootingIdentityStore).as(IdentityStore);
      });
      const command = await scripted(app, ['Typed-Password-7\n']);
      await command.execute('kate@example.com', {});

      expect(order).to.deep.equal(['lookup after boot']);
      expect(await (await app.resolve(PasswordHasher)).verify(await passwords.get(id), 'Typed-Password-7')).to.equal(true);
    });

    it('an unknown login fails the command without setting a password or naming the login', async () => {
      const x = await setup({ password: OLD });
      const command = await scripted(x.app, ['Valid-Password-5\n']);
      const error = await rejection(command.execute('nobody@example.com', {}));
      expect(error).to.be.instanceOf(InvalidArgument);
      expect(command.printed).to.deep.equal([]);
      expect([...command.logged, error.message].join('\n')).to.not.contain('nobody');
      expect(x.passwords.sets).to.have.length(0);
      expect(x.events.all()).to.have.length(0);
    });
  });
});
