import 'mocha';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { existsSync, readdirSync } from 'node:fs';
import { join, normalize, resolve } from 'node:path';
import mjml2html from 'mjml';
import { DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { Configuration, FrameworkConfiguration, InvalidConfiguration } from '@spinajs/configuration';
import { IOFail } from '@spinajs/exceptions';
import { FsBootstrapper, fsService, getFs } from '@spinajs/fs';
import { Templates } from '@spinajs/templates';
import { MjmlRenderer } from '@spinajs/templates-mjml';
import { EmailSenderSmtp } from '@spinajs/email-smtp-transport';

import { DefaultEmailService, EmailPasswordMailer, IEmail, IPasswordMail, PasswordMailConfiguration } from '../src/index.js';
import CONFIGURATION_SCHEMA from '../src/schemas/email.smtp.configuration.js';
import shipped from '../src/config/email.js';
import { dump, holds, recordingLog } from './capture.js';

const SECRET = 'Zx9-secret_Q7w';
const URL_BASE = 'https://app.example.com/password-reset';
const LINK = `${URL_BASE}?token=${SECRET}&email=alice%40example.com`;
const BUILTIN = resolve(process.cwd(), 'src', 'templates');
const PURPOSES = ['reset', 'invite', 'verify', 'code', 'account-exists', 'email-change'] as const;

const dir = (path: string) => resolve(normalize(join(process.cwd(), 'test', path)));
/** How the template engine writes a model value into HTML. */
const inHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/=/g, '&#x3D;');
const noopLog = new Proxy({}, { get: () => () => undefined }) as never;

const aMail = (over: Partial<IPasswordMail> = {}): IPasswordMail => ({
  identity: { type: 'user', id: 'u-1' },
  purpose: 'reset',
  to: { email: 'alice@example.com', name: 'Alice' },
  secret: SECRET,
  url: URL_BASE,
  ttlSeconds: 3600,
  ...over,
});

class TemplatesConfiguration extends FrameworkConfiguration {
  // The tests are written against no package config; the file sources would load every installed @spinajs package's.
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad() {
    return {
      intl: { defaultLocale: 'en', locales: ['en'] },
      logger: {
        targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '{message}' }],
        rules: [{ name: '*', level: 'error', target: 'Empty' }],
      },
      system: { dirs: { locales: [dir('./locales')] } },
      fs: {
        defaultProvider: 'email-templates',
        providers: [
          { service: 'fsNative', name: 'email-templates', basePath: dir('./templates') },
          { service: 'fsNative', name: 'email-builtin-templates', basePath: BUILTIN },
          { service: 'fsNative', name: 'project-templates', basePath: dir('./templates/project') },
        ],
      },
      email: { templateFs: 'email-templates', connections: [], defaultConnection: 'test' },
    };
  }
}

/** The configuration of `values` validated by the email schema, as an app boots it. */
function configurationOf(values: Record<string, unknown>): Class<Configuration> {
  const json = JSON.stringify(values);
  return class SchemaConfiguration extends FrameworkConfiguration {
    protected loadSources(): void {
      this.Sources = [];
    }
    protected onLoad(): unknown {
      return JSON.parse(json) as unknown;
    }
  };
}

async function violationsOf(template: unknown, purpose = 'reset'): Promise<string[]> {
  const child = DI.RootContainer.child();
  try {
    child.register(CONFIGURATION_SCHEMA).asValue('__configurationSchema__');
    child.register(configurationOf({ email: { connections: [], defaultConnection: 'test', password: { [purpose]: { template } } } })).as(Configuration);
    await child.resolve(Configuration);
    return [];
  } catch (e) {
    if (e instanceof InvalidConfiguration) return e.violations.map((v) => v.path);
    throw e;
  } finally {
    await child.dispose();
  }
}

/** EmailPasswordMailer -> DefaultEmailService -> the SMTP sender, whose transport records what it would send. */
async function pipeline(options: PasswordMailConfiguration = { connection: 'test' }) {
  const templates = await DI.resolve(Templates);
  const sent: { html?: string; text?: string; subject: string }[] = [];
  const handed: IEmail[] = [];

  const sender = new EmailSenderSmtp({ service: 'EmailSenderSmtp', name: 'test', host: 'localhost', port: 25, resilience: { retries: 0, delay: 1, timeout: 1000 }, defaults: { mailFrom: 'no-reply@example.com' } });
  Object.defineProperty(sender, 'Log', { value: noopLog, writable: true, configurable: true });
  const s = sender as unknown as Record<string, unknown>;
  s.Templates = templates;
  s.defaultTemplateFs = getFs('email-templates');
  s.Transporter = { sendMail: async (o: { html?: string; text?: string; subject: string }) => (sent.push(o), { messageId: 'ok' }) };
  s.SendPipeline = (sender as unknown as { buildSendPipeline(): unknown }).buildSendPipeline();
  const send = sender.send.bind(sender);
  sender.send = async (email: IEmail) => {
    handed.push(email);
    await send(email);
  };

  const service = new DefaultEmailService();
  const { log } = recordingLog();
  (service as unknown as Record<string, unknown>).Senders = new Map([['test', sender]]);
  (service as unknown as Record<string, unknown>).Queue = { emit: async () => undefined };
  Object.defineProperty(service, 'Log', { value: log, configurable: true });
  Object.defineProperty(service, 'IsProduction', { value: false, configurable: true });
  Object.defineProperty(service, 'Configuration', { value: { connections: [sender.Options], defaultConnection: 'test' }, configurable: true });

  const mailer = new EmailPasswordMailer({ email: service, options, defaultConnection: 'test' });
  return { mailer, templates, sent, handed };
}

async function failure(p: Promise<unknown>): Promise<Error> {
  return p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: Error) => e,
  );
}

describe('EmailPasswordMailer MJML templates (MAIL-1, D14)', function () {
  this.timeout(60_000);

  before(async () => {
    DI.clearCache();
    DI.resolve(FsBootstrapper).bootstrap();
    DI.register(TemplatesConfiguration).as(Configuration);
    await DI.resolve(Configuration);
    await DI.resolve(fsService);
  });

  after(() => {
    sinon.restore();
    DI.unregister(TemplatesConfiguration);
    DI.clearCache();
  });

  afterEach(() => sinon.restore());

  it('without template config, reset and invite render HTML with the subject, the ActionUrl and the expiry, and the mail redacts the secret and the link', async () => {
    const x = await pipeline();
    await x.mailer.send(aMail());
    await x.mailer.send(aMail({ purpose: 'invite', ttlSeconds: 900 }));

    const [reset, invite] = x.sent;
    expect(reset.html).to.match(/^<!doctype html>/i);
    expect(reset.html).to.contain('Reset your password');
    expect(reset.html).to.contain(inHtml(LINK));
    expect(reset.html).to.contain('60 minutes');
    expect(invite.html).to.contain('Set up your account');
    expect(invite.html).to.contain(inHtml(LINK));
    expect(invite.html).to.contain('15 minutes');

    for (const email of x.handed) {
      expect(email.redact).to.deep.equal([SECRET, LINK]);
    }
    expect(x.handed.map((e) => e.template)).to.deep.equal([
      { file: 'authn/reset.mjml', fs: 'email-builtin-templates' },
      { file: 'authn/invite.mjml', fs: 'email-builtin-templates' },
    ]);
  });

  it('without a reset url the built-in template shows the token instead of the button', async () => {
    const x = await pipeline();
    await x.mailer.send(aMail({ url: '' }));
    expect(x.sent[0].html).to.contain(SECRET);
    expect(x.sent[0].html).to.not.contain(URL_BASE);
  });

  it('renders email.password.appName into the header', async () => {
    const x = await pipeline({ connection: 'test', appName: 'Example Shop' });
    await x.mailer.send(aMail());
    expect(x.sent[0].html).to.contain('Example Shop');
  });

  it("a template path renders the project's file from email.templateFs instead", async () => {
    const x = await pipeline({ connection: 'test', reset: { template: 'custom/reset.mjml' } });
    await x.mailer.send(aMail());
    await x.mailer.send(aMail({ purpose: 'invite' }));
    expect(x.sent[0].html).to.contain('project-custom-reset');
    expect(x.sent[0].html).to.contain(inHtml(LINK));
    expect(x.sent[1].html).to.not.contain('project-custom-reset');
    expect(x.sent[1].html).to.contain('Set up your account');
  });

  it('{ file, fs } renders the file from that filesystem', async () => {
    const x = await pipeline({ connection: 'test', reset: { template: { file: 'reset.mjml', fs: 'project-templates' } } });
    await x.mailer.send(aMail());
    expect(x.sent[0].html).to.contain('project-fs-reset');
  });

  it('never sets text; Templates.render renders the .mjml file with MjmlRenderer', async () => {
    const x = await pipeline();
    const render = sinon.spy(x.templates, 'render');
    await x.mailer.send(aMail());

    expect(x.handed[0].text).to.equal(undefined);
    expect(x.sent[0].text).to.equal(undefined);
    expect(render.calledOnce).to.equal(true);
    const file = render.firstCall.args[0];
    expect(file.endsWith('.mjml'), file).to.equal(true);
    expect(x.templates.getRendererFor('.mjml')).to.be.instanceOf(MjmlRenderer);
    expect(render.firstCall.args[1]).to.include({ ActionUrl: LINK, ResetUrl: LINK, Token: SECRET, ExpiresInMinutes: 60, Purpose: 'reset', IsInvite: false, Name: 'Alice', Email: 'alice@example.com' });
  });

  it('a rendering error is an IOFail that holds neither the secret nor the link', async () => {
    const x = await pipeline();
    sinon.stub(x.templates, 'render').rejects(new Error(`cannot render ${LINK} for ${SECRET}`));

    const err = await failure(x.mailer.send(aMail()));
    expect(err).to.be.instanceOf(IOFail);
    const text = dump(err);
    expect(holds(text, SECRET)).to.equal(false);
    expect(text).to.not.contain(`${URL_BASE}?`);
    expect(x.sent).to.have.length(0);
  });

  it('every built-in template compiles with zero MJML errors, with and without a link', async () => {
    const templates = await DI.resolve(Templates);
    const files = readdirSync(join(BUILTIN, 'authn')).filter((f) => f.endsWith('.mjml'));
    expect(files.sort()).to.deep.equal(PURPOSES.map((p) => `${p}.mjml`).sort());
    for (const file of files) {
      for (const ActionUrl of [LINK, '']) {
        const model = { Purpose: file.replace('.mjml', ''), Name: 'Alice', Email: 'alice@example.com', ActionUrl, ResetUrl: ActionUrl, Token: SECRET, Code: '482913', ExpiresInMinutes: 60, AppName: 'Example', IsInvite: file === 'invite.mjml', Subject: 'Subject' };
        const source = await templates.compile(join(BUILTIN, 'authn', file), 'handlebars', model);
        const { errors } = await mjml2html(source, { validationLevel: 'soft' });
        expect(errors, `${file} ${ActionUrl ? 'with' : 'without'} a link`).to.deep.equal([]);
      }
    }
  });

  it('ships every purpose with its built-in template in email-builtin-templates, under lib/templates', () => {
    for (const purpose of PURPOSES) {
      expect(shipped.email.password[purpose].template).to.deep.equal({ file: `authn/${purpose}.mjml`, fs: 'email-builtin-templates' });
      expect(existsSync(join(BUILTIN, 'authn', `${purpose}.mjml`)), purpose).to.equal(true);
    }
    const provider = shipped.fs.providers.find((p) => p.name === 'email-builtin-templates');
    expect(provider?.service).to.equal('fsNative');
    expect(normalize(provider!.basePath).endsWith(join('@spinajs', 'email', 'lib', 'templates'))).to.equal(true);
  });

  describe('config validation of email.password.<purpose>.template', () => {
    for (const template of [null, '', 'reset.hbs', 'reset.mjml.txt', { file: 'reset.hbs', fs: 'mail' }, { file: '', fs: 'mail' }, { file: 'reset.mjml', fs: '' }, { file: 'reset.mjml' }]) {
      it(`refuses ${JSON.stringify(template)} at boot`, async () => {
        const paths = await violationsOf(template);
        expect(
          paths.some((p) => p.startsWith('email.password.reset.template')),
          paths.join(', '),
        ).to.equal(true);
      });
    }

    for (const template of ['my/reset.mjml', { file: 'reset.mjml', fs: 'mail' }]) {
      it(`accepts ${JSON.stringify(template)}`, async () => {
        expect(await violationsOf(template)).to.deep.equal([]);
      });
    }
  });

  describe('the verify mail (FEAT-2)', () => {
    it('without template config renders authn/verify.mjml with the default subject, the ActionUrl and the expiry, and redacts the secret and the link', async () => {
      const x = await pipeline();
      await x.mailer.send(aMail({ purpose: 'verify', ttlSeconds: 86400 }));

      const [email] = x.handed;
      expect(email.template).to.deep.equal({ file: 'authn/verify.mjml', fs: 'email-builtin-templates' });
      expect(email.subject).to.equal('Confirm your email address');
      expect(email.tag).to.equal('authn-password-verify');
      expect(email.redact).to.deep.equal([SECRET, LINK]);
      expect(email.text).to.equal(undefined);
      expect(x.sent[0].html).to.match(/^<!doctype html>/i);
      expect(x.sent[0].html).to.contain('Confirm your email address');
      expect(x.sent[0].html).to.contain(inHtml(LINK));
      expect(x.sent[0].html).to.contain('1440 minutes');
    });

    it('without a verify url the built-in template shows the token instead of the button', async () => {
      const x = await pipeline();
      await x.mailer.send(aMail({ purpose: 'verify', url: '' }));
      expect(x.sent[0].html).to.contain(SECRET);
      expect(x.sent[0].html).to.not.contain(URL_BASE);
    });

    it('email.password.verify.subject and email.password.verify.template override the built-in ones', async () => {
      const x = await pipeline({ connection: 'test', verify: { subject: 'Please confirm', template: 'custom/verify.mjml' } });
      await x.mailer.send(aMail({ purpose: 'verify' }));
      expect(x.handed[0].subject).to.equal('Please confirm');
      expect(x.sent[0].html).to.contain('project-custom-verify');
      expect(x.sent[0].html).to.contain(inHtml(LINK));
    });

    it('validates email.password.verify.template like the other purposes', async () => {
      expect(await violationsOf('my/verify.mjml', 'verify')).to.deep.equal([]);
      for (const template of [null, '', 'verify.hbs']) {
        const paths = await violationsOf(template, 'verify');
        expect(
          paths.some((p) => p.startsWith('email.password.verify.template')),
          paths.join(', '),
        ).to.equal(true);
      }
    });
  });

  describe('the code mail (FEAT-3)', () => {
    const CODE = '482913';
    const aCodeMail = (over: Partial<IPasswordMail> = {}) => aMail({ purpose: 'code', secret: CODE, code: CODE, url: '', ttlSeconds: 600, ...over });

    it('renders authn/code.mjml with the default subject, the code and the expiry, and redacts the code', async () => {
      const x = await pipeline();
      await x.mailer.send(aCodeMail());

      const [email] = x.handed;
      expect(email.template).to.deep.equal({ file: 'authn/code.mjml', fs: 'email-builtin-templates' });
      expect(email.subject).to.equal('Your sign-in code');
      expect(email.tag).to.equal('authn-password-code');
      expect(email.redact).to.deep.equal([CODE]);
      expect(email.text).to.equal(undefined);
      expect(x.sent[0].html).to.match(/^<!doctype html>/i);
      expect(x.sent[0].html).to.contain('Your sign-in code');
      expect(x.sent[0].html).to.contain(CODE);
      expect(x.sent[0].html).to.contain('10 minutes');
    });

    it('shows no link and no button, whatever url the mail was given', async () => {
      const x = await pipeline();
      await x.mailer.send(aCodeMail({ url: URL_BASE }));
      expect(x.handed[0].model).to.include({ ActionUrl: '', ResetUrl: '' });
      expect(x.sent[0].html).to.not.contain(URL_BASE);
      expect(x.handed[0].redact).to.deep.equal([CODE]);
    });

    it('gives the template Code beside the other fields, and an empty Code to mails that carry none', async () => {
      const x = await pipeline();
      const render = sinon.spy(x.templates, 'render');
      await x.mailer.send(aCodeMail());
      await x.mailer.send(aMail());
      expect(render.firstCall.args[1]).to.include({ Code: CODE, Purpose: 'code', Token: CODE, ExpiresInMinutes: 10, Email: 'alice@example.com' });
      expect(render.secondCall.args[1]).to.include({ Code: '' });
    });

    it('email.password.code.subject and email.password.code.template override the built-in ones', async () => {
      const x = await pipeline({ connection: 'test', code: { subject: 'Your login code', template: 'custom/code.mjml' } });
      await x.mailer.send(aCodeMail());
      expect(x.handed[0].subject).to.equal('Your login code');
      expect(x.sent[0].html).to.contain('project-custom-code');
      expect(x.sent[0].html).to.contain(CODE);
    });

    it('validates email.password.code.template like the other purposes', async () => {
      expect(await violationsOf('my/code.mjml', 'code')).to.deep.equal([]);
      for (const template of [null, '', 'code.hbs']) {
        const paths = await violationsOf(template, 'code');
        expect(
          paths.some((p) => p.startsWith('email.password.code.template')),
          paths.join(', '),
        ).to.equal(true);
      }
    });

    it('a rendering error is an IOFail that does not hold the code', async () => {
      const x = await pipeline();
      sinon.stub(x.templates, 'render').rejects(new Error(`cannot render for ${CODE}`));
      const err = await failure(x.mailer.send(aCodeMail()));
      expect(err).to.be.instanceOf(IOFail);
      expect(holds(dump(err), CODE)).to.equal(false);
      expect(x.sent).to.have.length(0);
    });
  });

  it('the email-change mail says someone asked for the address, and neither names the account nor calls it the reader\'s', async () => {
    const x = await pipeline();
    await x.mailer.send(aMail({ purpose: 'email-change' }));
    const html = x.sent[0].html!;
    expect(html).to.contain('Someone asked to use alice@example.com as the email address of an account');
    expect(html).to.contain('the account keeps its old address');
    expect(html).to.not.match(/your account/i);
    expect(html + (x.sent[0].text ?? '')).to.not.contain('Alice');
    expect(html).to.contain(inHtml(LINK));
  });

  describe('the account-exists mail (FEAT-4)', () => {
    const exists = (over: Partial<IPasswordMail> = {}) => aMail({ purpose: 'account-exists', secret: '', ...over });

    it('renders authn/account-exists.mjml with the default subject and the plain reset page, and redacts nothing', async () => {
      const x = await pipeline();
      await x.mailer.send(exists());

      const [email] = x.handed;
      expect(email.template).to.deep.equal({ file: 'authn/account-exists.mjml', fs: 'email-builtin-templates' });
      expect(email.subject).to.equal('You already have an account');
      expect(email.tag).to.equal('authn-password-account-exists');
      expect(email.redact, 'no secret and no secret link').to.deep.equal([]);
      expect(email.text).to.equal(undefined);
      expect(x.sent[0].html).to.match(/^<!doctype html>/i);
      expect(x.sent[0].html).to.contain('You already have an account');
      expect(x.sent[0].html).to.contain(URL_BASE);
      expect(x.sent[0].html).to.not.contain('token');
    });

    it('passes the reset page as ActionUrl, without a token or an address query', async () => {
      const x = await pipeline();
      const render = sinon.spy(x.templates, 'render');
      await x.mailer.send(exists());
      expect(render.firstCall.args[1]).to.include({ ActionUrl: URL_BASE, ResetUrl: URL_BASE, Token: '', Purpose: 'account-exists', Email: 'alice@example.com' });
    });

    it('without a reset url it still renders, with no button', async () => {
      const x = await pipeline();
      await x.mailer.send(exists({ url: '' }));
      expect(x.sent[0].html).to.contain('You already have an account');
      expect(x.sent[0].html).to.not.contain('<a ');
    });

    it('email.password.account-exists.subject and .template override the built-in ones', async () => {
      const x = await pipeline({ connection: 'test', 'account-exists': { subject: 'Welcome back', template: 'custom/account-exists.mjml' } });
      await x.mailer.send(exists());
      expect(x.handed[0].subject).to.equal('Welcome back');
      expect(x.sent[0].html).to.contain('project-custom-account-exists');
      expect(x.sent[0].html).to.contain(URL_BASE);
    });

    it('validates email.password.account-exists.template like the other purposes', async () => {
      expect(await violationsOf('my/account-exists.mjml', 'account-exists')).to.deep.equal([]);
      for (const template of [null, '', 'account-exists.hbs']) {
        const paths = await violationsOf(template, 'account-exists');
        expect(
          paths.some((p) => p.startsWith('email.password.account-exists.template')),
          paths.join(', '),
        ).to.equal(true);
      }
    });
  });
});
