import 'mocha';
import { expect } from 'chai';
import { resolve } from 'path';
import { setTimeout as sleep } from 'timers/promises';

import { Cli } from '@spinajs/cli';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { Constructor, DI, Injectable, PerInstanceCheck } from '@spinajs/di';
import { FsBootstrapper } from '@spinajs/fs';
import { BlackHoleQueueClient, QueueClient, QueueMessage } from '@spinajs/queue';

const subscribed: string[] = [];
const unsubscribed: string[] = [];

const nameOf = (channel: string | Constructor<QueueMessage>) => (typeof channel === 'string' ? channel : channel.name);

@Injectable(QueueClient)
@PerInstanceCheck()
class ServerTestQueueClient extends BlackHoleQueueClient {
  public async subscribe(channel: string | Constructor<QueueMessage>): Promise<void> {
    subscribed.push(nameOf(channel));
  }

  public unsubscribe(channel: string | Constructor<QueueMessage>): void {
    unsubscribed.push(nameOf(channel));
  }
}

class ServerConfiguration extends FrameworkConfiguration {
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
      email: { templateFs: 'templates', connections: [{ name: 'test', service: 'BlackHoleEmailSender' }] },
      queue: {
        default: 'jobs',
        routing: {},
        connections: [{ name: 'jobs', service: ServerTestQueueClient.name, defaultQueueChannel: 'jobs', defaultTopicChannel: 'events' }],
      },
    };
  }
}

describe('email-server run by the CLI', () => {
  beforeEach(() => {
    subscribed.length = 0;
    unsubscribed.length = 0;
    DI.clearCache();
    // The bin runs the bootstrappers before the command.
    DI.resolve(FsBootstrapper).bootstrap();
    DI.register(ServerConfiguration).as(Configuration);
    DI.register(() => ['node', 'script.js', 'email-server']).as('__cli_argv_provider__');
  });

  afterEach(async () => {
    await DI.dispose();
    DI.unregister(ServerConfiguration);
  });

  it('consumes deferred mails until the stop signal', async () => {
    let returned = false;
    const run = (async () => {
      await DI.resolve(Cli);
      returned = true;
    })();

    while (!subscribed.length && !returned) {
      await Promise.race([run, sleep(10)]);
    }
    await sleep(50);
    expect(subscribed).to.deep.eq(['EmailSend']);
    expect(returned, 'the bin exits the process when the command returns').to.eq(false);

    process.emit('SIGTERM', 'SIGTERM');
    await run;
    expect(unsubscribed).to.deep.eq(['EmailSend']);
  });
});
