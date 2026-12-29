import 'mocha';
import { expect } from 'chai';
import { resolve } from 'path';

import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI, Injectable, NewInstance } from '@spinajs/di';
import { FsBootstrapper, getFs } from '@spinajs/fs';

import { EmailConnectionOptions, EmailSender, EmailService, IEmail, emailSend } from '../src/index.js';

const sent: Array<{ subject: string; attachment?: string; templates: boolean }> = [];

/** Reads what a real transport reads: the default template file system and one the mail names. */
@Injectable(EmailSender)
@NewInstance()
class FsTestSender extends EmailSender {
  constructor(public Options: EmailConnectionOptions) {
    super();
  }

  public async send(email: IEmail): Promise<void> {
    sent.push({ subject: email.subject, attachment: email.attachements?.[0]?.file, templates: await getFs('templates').exists('test.pug') });
  }
}

let templateFs = '';
let otherProviders: object[] = [];

class FsConfiguration extends FrameworkConfiguration {
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): unknown {
    return {
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
      fs: {
        defaultProvider: 'templates',
        providers: [{ service: 'fsNative', name: 'templates', basePath: resolve(process.cwd(), 'test', 'templates') }, ...otherProviders],
      },
      email: { templateFs, connections: ['test', 'second'].map((name) => ({ name, service: FsTestSender.name })) },
      queue: { default: 'none', routing: {}, connections: [{ name: 'none', service: 'BlackHoleQueueClient', defaultQueueChannel: 'jobs', defaultTopicChannel: 'events' }] },
    };
  }
}

describe('a mail in a process that did not start the file systems', () => {
  beforeEach(() => {
    sent.length = 0;
    otherProviders = [];
    DI.clearCache();
    // Every process runs the bootstrappers; nothing resolves fsService.
    DI.resolve(FsBootstrapper).bootstrap();
    DI.register(FsConfiguration).as(Configuration);
  });

  afterEach(async () => {
    await DI.dispose();
    DI.unregister(FsConfiguration);
  });

  for (const name of ['templates', '']) {
    it(`is sent with email.templateFs '${name}'`, async () => {
      templateFs = name;
      await DI.resolve(Configuration);

      await emailSend({ connection: 'test', to: ['a@b.c'], subject: 'Hello', attachements: [{ name: 'logo', path: 'test.pug' }] });

      expect(sent).to.have.length(1);
      expect(sent[0]).to.include({ subject: 'Hello', templates: true });
      expect(sent[0]?.attachment).to.match(/test\.pug$/);
    });
  }

  describe('and does not import the package of one of them', () => {
    beforeEach(() => {
      otherProviders = [{ service: 'fsNotImported', name: 'uploads' }];
    });

    it("starts the senders with email.templateFs ''", async () => {
      templateFs = '';
      await DI.resolve(Configuration);

      const emails = await DI.resolve(EmailService);
      const job = await emails.sendDeferred({ connection: 'test', to: ['a@b.c'], subject: 'Hello' });

      expect(job.subject).to.equal('Hello');
    });

    it('names the missing provider with email.templateFs set', async () => {
      templateFs = 'templates';
      await DI.resolve(Configuration);

      let error: unknown;
      try {
        await DI.resolve(EmailService);
      } catch (e) {
        error = e;
      }

      expect(String(error)).to.include('fsNotImported');
    });
  });
});
