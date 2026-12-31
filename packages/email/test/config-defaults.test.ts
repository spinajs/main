import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI } from '@spinajs/di';
import { Configuration, ConfigVar, FrameworkConfiguration, InvalidConfiguration } from '@spinajs/configuration';

import shipped from '../src/config/email.js';
import { DefaultEmailService, EmailSend } from '../src/index.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

let values: Record<string, unknown> = {};

class DefaultsConf extends FrameworkConfiguration {
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): unknown {
    return { email: values };
  }
}

async function boot(email: Record<string, unknown>): Promise<Configuration> {
  values = email;
  DI.clearCache();
  DI.register(DefaultsConf).as(Configuration);
  return DI.resolve(Configuration);
}

/** What a lazy value reads while its variable is not set. */
const unset = () => new ConfigVar(() => null);

class ProbedEmailService extends DefaultEmailService {
  public readonly Emitted: unknown[] = [];

  public get ChecksAttachments(): boolean {
    return this.CheckAttachments;
  }
}

function service(): ProbedEmailService {
  const email = new ProbedEmailService();
  Object.defineProperty(email, 'Queue', { value: { emit: (job: unknown) => Promise.resolve(email.Emitted.push(job)) } });
  return email;
}

describe('email configuration defaults', function () {
  this.timeout(15000);

  after(() => {
    DI.unregister(DefaultsConf);
    DI.clearCache();
  });

  it('comes from the schema', async () => {
    const cfg = await boot({});
    const template = (file: string) => ({ file: `authn/${file}.mjml`, fs: 'email-builtin-templates' });
    expect(cfg.get('email')).to.deep.eq({
      templateFs: 'email-templates',
      retry: { count: 3 },
      attachments: { check: true },
      connections: [],
      password: {
        reset: { subject: 'Reset your password', template: template('reset') },
        invite: { subject: 'Set up your account', template: template('invite') },
        verify: { subject: 'Confirm your email address', template: template('verify') },
        code: { subject: 'Your sign-in code', template: template('code') },
        'account-exists': { subject: 'You already have an account', template: template('account-exists') },
        'email-change': { subject: 'Confirm your new email address', template: template('email-change') },
      },
    });
  });

  it('leaves the resilience of a connection to its sender class', async () => {
    const cfg = await boot({ connections: [{ name: 'main', service: 'BlackHoleEmailSender' }] });
    expect(cfg.get('email.connections')).to.deep.eq([{ name: 'main', service: 'BlackHoleEmailSender' }]);
  });

  it('keeps a password purpose default the app did not override', async () => {
    const cfg = await boot({ password: { reset: { subject: 'Zmień hasło' } } });
    expect(cfg.get('email.password.reset')).to.deep.eq({ subject: 'Zmień hasło', template: { file: 'authn/reset.mjml', fs: 'email-builtin-templates' } });
  });

  it('refuses the password of a connection whose protocol is not registered, and keeps one that holds :// further on', async () => {
    const connections = (password: string) => ({ connections: [{ name: 'main', service: 'BlackHoleEmailSender', password }] });

    await expect(boot(connections('aws-secrets://prod/smtp#password'))).to.be.rejectedWith(InvalidConfiguration, 'email.connections.0.password');
    expect((await boot(connections('a+b/c=://d'))).get('email.connections[0].password')).to.eq('a+b/c=://d');
  });

  for (const [what, email] of [
    ['a negative retry count', { retry: { count: -1 } }],
    ['a fractional retry count', { retry: { count: 1.5 } }],
    ['port 0', { connections: [{ name: 'main', service: 'BlackHoleEmailSender', port: 0 }] }],
    ['a negative port', { connections: [{ name: 'main', service: 'BlackHoleEmailSender', port: -1 }] }],
    ['port 65536', { connections: [{ name: 'main', service: 'BlackHoleEmailSender', port: 65536 }] }],
    ['a negative resilience retries', { connections: [{ name: 'main', service: 'BlackHoleEmailSender', resilience: { retries: -1 } }] }],
    ['a zero resilience timeout', { connections: [{ name: 'main', service: 'BlackHoleEmailSender', resilience: { timeout: 0 } }] }],
  ] as const) {
    it(`fails the boot on ${what}`, async () => {
      await expect(boot(email)).to.be.rejectedWith(InvalidConfiguration);
    });
  }

  describe('a lazy value that is not set', () => {
    for (const key of ['port', 'templates', 'ssl', 'host', 'user', 'password']) {
      it(`leaves connections[].${key} unset`, async () => {
        const cfg = await boot({ connections: [{ name: 'main', service: 'BlackHoleEmailSender', [key]: unset() }] });
        expect(cfg.get(`email.connections.0.${key}`)).to.eq(null);
      });
    }

    it('leaves templates.defaults and resilience.timeout of a connection unset', async () => {
      const cfg = await boot({ connections: [{ name: 'main', service: 'BlackHoleEmailSender', templates: { defaults: unset() }, resilience: { timeout: unset() } }] });
      expect(cfg.get('email.connections.0.templates.defaults')).to.eq(null);
      expect(cfg.get('email.connections.0.resilience.timeout')).to.eq(null);
    });

    it('keeps the attachment check on', async () => {
      await boot({ attachments: { check: unset() } });
      expect(service().ChecksAttachments).to.eq(true);
    });

    it('queues a deferred mail with the default retry count', async () => {
      await boot({ retry: { count: unset() } });
      const job: EmailSend = await service().sendDeferred({ connection: 'main', to: ['alice@example.com'], subject: 'Hi', text: 'Hi' });
      expect(job.RetryCount).to.eq(3);
    });
  });

  it('checks the port a lazy value holds', async () => {
    const connection = (port: ConfigVar) => ({ connections: [{ name: 'main', service: 'BlackHoleEmailSender', port }] });
    const cfg = await boot(connection(new ConfigVar(() => '2525')));
    expect(cfg.get('email.connections.0.port')).to.eq(2525);
    await expect(boot(connection(new ConfigVar(() => '70000')))).to.be.rejectedWith(InvalidConfiguration);
  });
});

describe('email shipped config', () => {
  it('holds email.templateFs, which other packages read without the email schema', () => {
    expect(shipped.email.templateFs).to.eq('email-templates');
  });

  it('reads the built-in templates from the installed package', () => {
    const provider = shipped.fs.providers.find((p) => p.name === 'email-builtin-templates');

    expect(provider?.basePath.replace(/\\/g, '/')).to.match(/\/node_modules\/@spinajs\/email\/lib\/templates$/);
  });
});
