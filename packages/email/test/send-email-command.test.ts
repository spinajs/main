import 'mocha';
import { expect } from 'chai';
import { resolve } from 'path';

import { Cli } from '@spinajs/cli';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI, Injectable, NewInstance } from '@spinajs/di';
import { FsBootstrapper } from '@spinajs/fs';

import { EmailConnectionOptions, EmailSender, IEmail } from '../src/index.js';

const sent: IEmail[] = [];

@Injectable(EmailSender)
@NewInstance()
class CommandTestSender extends EmailSender {
  constructor(public Options: EmailConnectionOptions) {
    super();
  }

  public async send(email: IEmail): Promise<void> {
    sent.push(email);
  }
}

class CliConfiguration extends FrameworkConfiguration {
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): unknown {
    return {
      system: { dirs: { cli: [resolve(process.cwd(), 'src', 'cli')] } },
      logger: {
        targets: [{ name: 'Empty', type: 'BlackHoleTarget' }],
        rules: [{ name: '*', level: 'trace', target: 'Empty' }],
      },
      fs: {
        defaultProvider: 'templates',
        providers: [{ service: 'fsNative', name: 'templates', basePath: resolve(process.cwd(), 'test', 'templates') }],
      },
      email: { templateFs: 'templates', connections: [{ name: 'test', service: CommandTestSender.name }] },
      queue: {
        default: 'none',
        routing: {},
        connections: [{ name: 'none', service: 'BlackHoleQueueClient', defaultQueueChannel: 'jobs', defaultTopicChannel: 'events' }],
      },
    };
  }
}

describe('email-send run by the CLI', () => {
  beforeEach(() => {
    sent.length = 0;
    DI.clearCache();
    // The bin runs the bootstrappers before the command.
    DI.resolve(FsBootstrapper).bootstrap();
    DI.register(CliConfiguration).as(Configuration);
  });

  afterEach(async () => {
    await DI.dispose();
    DI.unregister(CliConfiguration);
  });

  it('sends the mail when nothing resolved the mail service before', async () => {
    DI.register(() => ['node', 'script.js', 'email-send', '-c', 'test', '-f', 'a@b.c', '-t', 'd@e.f,g@h.i', '-s', 'Hello', '--content', 'text']).as('__cli_argv_provider__');

    await DI.resolve(Cli);

    expect(sent).to.have.length(1);
    expect(sent[0]).to.include({ from: 'a@b.c', subject: 'Hello', text: 'text' });
    expect(sent[0]?.to).to.deep.eq(['d@e.f', 'g@h.i']);
  });
});
