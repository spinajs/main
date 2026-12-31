import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { QueueService } from '@spinajs/queue';
import { MemoryBroker, MemoryQueueClient } from '@spinajs/queue/testing';
import { expect } from 'chai';
import { DateTime } from 'luxon';

import { EmailSendFailed, EmailSent, IEmail } from '../src/index.js';

const BROKER = 'email-events';

class EventsConf extends FrameworkConfiguration {
  // The tests are written against no package config; the file sources would load every installed @spinajs package's.
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): unknown {
    return {
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
      queue: {
        default: 'memory',
        routing: {},
        connections: [{ service: 'MemoryQueueClient', name: 'memory', defaultQueueChannel: '/queue/test', defaultTopicChannel: '/topic/test', options: { broker: BROKER, deferred: true } }],
      },
    };
  }
}

const EMAIL: IEmail = {
  to: ['someone@spinajs.com'],
  from: 'sender@spinajs.com',
  subject: 'hello',
  connection: 'test',
  template: 'welcome.pug',
  model: { name: 'Someone' },
  text: 'hello there',
  tag: 'welcome',
  emailId: 'mail-1',
};

describe('email events', function () {
  this.timeout(15000);

  let queue: QueueService;

  // An earlier file may leave its own Configuration resolved.
  before(() => DI.dispose());

  beforeEach(async () => {
    DI.register(EventsConf).as(Configuration);
    await DI.resolve(Configuration);
    queue = await DI.resolve(QueueService);
  });

  afterEach(async () => {
    await DI.dispose();
    DI.unregister(EventsConf);
    MemoryBroker.drop(BROKER);
  });

  const deliverAll = () => (queue.get('memory') as MemoryQueueClient).deliverAll();

  it('hands a consumer of EmailSent the fields of the mail that was sent', async () => {
    const received: EmailSent[] = [];
    await queue.consume<EmailSent>(EmailSent, async (event) => void received.push(event));

    const sent = new EmailSent(EMAIL);
    await queue.emit(sent);
    await deliverAll();

    expect(received).to.have.length(1);
    const [event] = received;
    expect(event).to.be.instanceOf(EmailSent);
    expect(event).to.include({ Connection: 'test', From: 'sender@spinajs.com', Subject: 'hello', Template: 'welcome.pug', Content: 'hello there' });
    expect(event.To).to.deep.equal(['someone@spinajs.com']);
    expect(event.Model).to.deep.equal({ name: 'Someone' });
    expect(DateTime.isDateTime(event.SentAt)).to.equal(true);
    expect(event.SentAt.toMillis()).to.equal(sent.SentAt.toMillis());
  });

  it('hands a consumer of EmailSendFailed the mail, the job and the reason', async () => {
    const received: EmailSendFailed[] = [];
    await queue.consume<EmailSendFailed>(EmailSendFailed, async (event) => void received.push(event));

    const failed = new EmailSendFailed(EMAIL, new Error('mailbox full'), { jobId: 'job-1', attempt: 4, maxAttempts: 4, isFinal: true });
    await queue.emit(failed);
    await deliverAll();

    expect(received).to.have.length(1);
    const [event] = received;
    expect(event).to.be.instanceOf(EmailSendFailed);
    expect(event).to.include({ Connection: 'test', From: 'sender@spinajs.com', Subject: 'hello', Template: 'welcome.pug', Tag: 'welcome', EmailId: 'mail-1' });
    expect(event).to.include({ JobId: 'job-1', Attempt: 4, MaxAttempts: 4, Error: 'mailbox full' });
    expect(event.To).to.deep.equal(['someone@spinajs.com']);
    expect(DateTime.isDateTime(event.FailedAt)).to.equal(true);
    expect(event.FailedAt.toMillis()).to.equal(failed.FailedAt.toMillis());
  });
});
