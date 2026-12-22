import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';

import { AutoinjectService, checkOptions, Configuration, ConfigVar, FrameworkConfiguration, InvalidConfiguration, OptionsSchema } from '@spinajs/configuration';
import { DI, Injectable, NewInstance } from '@spinajs/di';
import { EmailConnectionOptions, EmailSender } from '@spinajs/email';
import { InternalLogger } from '@spinajs/internal-logger';

import { EmailSenderSmtp, SmtpConnectionOptions } from '../src/index.js';
import { smtpOptions } from './smtp-options.js';

const SECRET = 'planted-secret-7c1e';
const RESILIENCE = { retries: 2, delay: 500, timeout: 30_000 };

/** nodemailer's JSON transport builds the message and opens no connection. */
const OFFLINE = { jsonTransport: true };

@Injectable(EmailSender)
@NewInstance()
@OptionsSchema({
  type: 'object',
  required: ['allowedFromDomains'],
  properties: {
    allowedFromDomains: { type: 'array', items: { type: 'string' } },
    resilience: { type: 'object', default: {}, properties: { timeout: { type: 'integer', default: 5000 } } },
  },
})
class AuditedSmtpSender extends EmailSenderSmtp {}

class Mailer {
  @AutoinjectService('email.connections', EmailSender)
  public Senders: Map<string, EmailSenderSmtp>;
}

class ConnectionsConf extends FrameworkConfiguration {
  public static Connections: object[] = [];

  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): unknown {
    return {
      email: { templateFs: '', connections: ConnectionsConf.Connections },
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
    };
  }
}

async function boot(...connections: object[]): Promise<Map<string, EmailSenderSmtp>> {
  ConnectionsConf.Connections = connections;
  DI.clearCache();
  await DI.resolve(Configuration);
  return (await DI.resolve(Mailer)).Senders;
}

function refusal(options: object): InvalidConfiguration {
  try {
    checkOptions(EmailSenderSmtp, options);
  } catch (error) {
    if (error instanceof InvalidConfiguration) return error;
    throw error;
  }
  throw new Error('not refused');
}

const pathsOf = (error: InvalidConfiguration): string[] => error.violations.map((violation) => violation.path);

let warn: sinon.SinonStub;
const undeclared = (): unknown[] =>
  warn
    .getCalls()
    .filter((call) => String(call.args[1]).includes('is not declared by the options schema'))
    .map((call): unknown => call.args[0]);

describe('smtp transport - options schema', function () {
  this.timeout(30000);

  before(() => {
    DI.register(ConnectionsConf).as(Configuration);
  });

  after(() => {
    DI.unregister(ConnectionsConf);
    DI.unregister(AuditedSmtpSender);
    DI.clearCache();
  });

  beforeEach(() => {
    warn = sinon.stub(InternalLogger, 'warn');
  });

  afterEach(() => sinon.restore());

  it('fills the resilience defaults and leaves host, port and ssl to nodemailer', () => {
    expect(smtpOptions()).to.deep.eq({ service: 'EmailSenderSmtp', name: 'orders-mail', resilience: RESILIENCE });
    expect(smtpOptions({ resilience: { retries: 0 } }).resilience).to.deep.eq({ ...RESILIENCE, retries: 0 });
  });

  it('coerces the strings of environment variables, the flags inside options too', () => {
    const entry = { port: '2525', ssl: 'false', password: 12345, resilience: { timeout: '1000' }, options: { port: '465', secure: 'true', pool: 'false', requireTLS: 'true', ignoreTLS: 'false' } };

    expect(checkOptions<object>(EmailSenderSmtp, entry)).to.deep.eq({
      port: 2525,
      ssl: false,
      password: '12345',
      resilience: { ...RESILIENCE, timeout: 1000 },
      options: { port: 465, secure: true, pool: false, requireTLS: true, ignoreTLS: false },
    });
  });

  it('accepts null and undefined for what an unset variable leaves empty', () => {
    const unset = { host: null, port: null, ssl: null, user: null, password: null, defaults: { mailFrom: null }, options: { port: null, secure: null, pool: null } };

    expect(checkOptions<object>(EmailSenderSmtp, unset)).to.deep.eq({ ...unset, resilience: RESILIENCE });
    expect(smtpOptions({ host: undefined, port: undefined, user: undefined })).to.have.property('port', undefined);
  });

  const refused: [entry: object, path: string][] = [
    [{ port: 0 }, 'port'],
    [{ port: 65536 }, 'port'],
    [{ port: 25.5 }, 'port'],
    [{ ssl: 'yes' }, 'ssl'],
    [{ options: 'pool' }, 'options'],
    [{ options: { port: 70000 } }, 'options.port'],
    [{ options: { ignoreTLS: 'no' } }, 'options.ignoreTLS'],
    [{ resilience: { retries: -1 } }, 'resilience.retries'],
    [{ resilience: { retries: null } }, 'resilience.retries'],
    [{ resilience: { delay: -1 } }, 'resilience.delay'],
    [{ resilience: { timeout: 0 } }, 'resilience.timeout'],
    [{ resilience: { timeout: 1.5 } }, 'resilience.timeout'],
    [{ redirectTo: 'qa@example.com' }, 'redirectTo'],
  ];

  for (const [entry, path] of refused) {
    it(`refuses ${JSON.stringify(entry)}`, () => {
      expect(pathsOf(refusal(entry))).to.deep.eq([`EmailSenderSmtp.${path}`]);
    });
  }

  it('names the entry and the keys of a refusal, never a password, a token or a url', () => {
    const error = refusal({
      name: 'orders-mail',
      host: { url: SECRET },
      port: SECRET,
      user: { id: SECRET },
      password: { value: SECRET },
      options: { secure: SECRET, url: `smtp://u:${SECRET}@mail.example.invalid`, auth: { type: 'OAuth2', refreshToken: SECRET, privateKey: SECRET } },
    });

    expect(pathsOf(error)).to.have.members(['host', 'port', 'user', 'password', 'options.secure'].map((key) => `EmailSenderSmtp.${key}`));
    expect(error.message).to.include('entry orders-mail');
    expect(JSON.stringify([error.message, error, error.violations])).to.not.include(SECRET);
  });

  it('declares every key of a connection entry and every documented nodemailer option', () => {
    const every: Required<EmailConnectionOptions> = {
      service: 'EmailSenderSmtp',
      name: 'smtp-main',
      host: 'smtp.example.com',
      port: 465,
      ssl: true,
      user: 'app',
      password: SECRET,
      defaults: { mailFrom: 'Example <no-reply@example.com>' },
      templates: { defaults: { supportUrl: 'https://example.com/support' } },
      resilience: { retries: 0, delay: 1, timeout: 90_000 },
      redirectTo: ['qa@example.com'],
      options: {
        pool: true,
        maxConnections: 5,
        maxMessages: 100,
        rateDelta: 60_000,
        rateLimit: 100,
        requireTLS: true,
        tls: { minVersion: 'TLSv1.2', rejectUnauthorized: false },
        connectionTimeout: 10_000,
        dkim: { domainName: 'example.com', keySelector: 'mail', privateKey: SECRET },
        auth: { type: 'OAuth2', user: 'app@example.com', refreshToken: SECRET, customParams: { scope: 'send' } },
        proxy: 'http://proxy.example.com:3128',
        logger: true,
      },
    };

    expect(smtpOptions(every)).to.deep.eq(every);
    expect(undeclared()).to.deep.eq([]);
  });

  it('warns about a mistyped key and passes it on', () => {
    const typo: object = { redirectsTo: ['qa@example.com'] };

    expect(smtpOptions(typo)).to.have.deep.property('redirectsTo', ['qa@example.com']);
    expect(undeclared()).to.deep.eq([{ path: 'EmailSenderSmtp.redirectsTo', service: 'EmailSenderSmtp', entry: 'orders-mail', suggestion: 'redirectTo' }]);
  });

  it('hands logger, callbacks and TLS objects to nodemailer by reference', () => {
    class AppLogger {}
    const options = { logger: new AppLogger(), getSocket: () => undefined, tls: { ca: Buffer.from('ca') } };
    const checked = smtpOptions({ options }).options as typeof options;

    expect(checked.logger).to.eq(options.logger);
    expect(checked.getSocket).to.eq(options.getSocket);
    expect(checked.tls.ca).to.eq(options.tls.ca);
  });

  describe('through email.connections', () => {
    it('gives each sender its checked entry, with resolved configuration variables', async () => {
      const senders = await boot(
        { service: 'EmailSenderSmtp', name: 'main', host: 'smtp.example.com', port: new ConfigVar(() => '2525'), password: new ConfigVar(() => SECRET), options: OFFLINE },
        { service: 'EmailSenderSmtp', name: 'bulk', resilience: { retries: 0 }, options: OFFLINE },
      );

      expect(senders.get('main')?.Options).to.deep.eq({ service: 'EmailSenderSmtp', name: 'main', host: 'smtp.example.com', port: 2525, password: SECRET, options: OFFLINE, resilience: RESILIENCE });
      expect(senders.get('bulk')?.Options.resilience).to.deep.eq({ ...RESILIENCE, retries: 0 });
      expect(undeclared()).to.deep.eq([]);
    });

    it('leaves TLS to nodemailer when the ssl variable is not set', async () => {
      const senders = await boot({ service: 'EmailSenderSmtp', name: 'main', port: 465, ssl: new ConfigVar(() => null), options: OFFLINE });

      expect(senders.get('main')).to.have.nested.property('Transporter.options.secure', undefined);
    });

    it('refuses a bad entry with its configuration path, before the sender is built', async () => {
      const error: unknown = await boot({ service: 'EmailSenderSmtp', name: 'main', port: 70000, password: SECRET, options: OFFLINE }).catch((reason: unknown) => reason);

      expect(error).to.be.instanceOf(InvalidConfiguration);
      expect(error).to.have.property('message').that.includes('email.connections.0.port').and.does.not.include(SECRET);
    });

    it('applies the schema of a subclass beside the inherited one', async () => {
      const entry = { service: 'AuditedSmtpSender', name: 'audited', port: '587', options: OFFLINE };
      const senders = await boot({ ...entry, allowedFromDomains: ['example.com'] });

      const options: SmtpConnectionOptions | undefined = senders.get('audited')?.Options;
      expect(options).to.deep.include({ port: 587, allowedFromDomains: ['example.com'], resilience: { ...RESILIENCE, timeout: 5000 } });
      expect(undeclared()).to.deep.eq([]);

      const error: unknown = await boot(entry).catch((reason: unknown) => reason);
      expect(error).to.be.instanceOf(InvalidConfiguration);
      expect(error).to.have.property('message').that.includes('email.connections.0.allowedFromDomains').and.includes('class AuditedSmtpSender');
    });
  });
});
