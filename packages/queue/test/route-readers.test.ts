import 'mocha';
import { expect } from 'chai';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI, type ContainerSnapshot } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { DateTime } from 'luxon';
import { QueueMessageType, type IQueueMessage, type IQueueMessageRoutingOptions } from '../src/index.js';
import { MemoryQueueClient } from '../src/testing/index.js';

const routing: IQueueMessageRoutingOptions = {
  Text: '/queue/text',
  TextList: ['/queue/a', '/queue/b', '/queue/a'],
  One: { channel: '/queue/one', deadLetterChannel: '/queue/one.dlq', maxRetries: 0 },
  OneOnOther: { connection: 'other', channel: '/queue/one', deadLetterChannel: '/queue/one.dlq', maxRetries: 2 },
  OneWithoutChannel: { maxRetries: 4 },
  OneEmpty: { channel: '' },
  TextListEmpty: ['', '/queue/a'],
  ListEmpty: [{ channel: '' }],
  List: [
    { connection: 'other', channel: '/queue/other', deadLetterChannel: '/queue/other.dlq', maxRetries: 9 },
    { channel: '/queue/first' },
    { connection: 'main', deadLetterChannel: '/queue/second.dlq', maxRetries: 3 },
    { connection: 'main', channel: '/queue/first', deadLetterChannel: '/queue/third.dlq', maxRetries: 5 },
  ],
  ListOnOther: [{ connection: 'other', channel: '/queue/other', deadLetterChannel: '/queue/other.dlq', maxRetries: 9 }],
};

class RoutingConf extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return {
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
      queue: { default: 'main', routing, connections: [] },
    };
  }
}

describe('routing of one connection', () => {
  let container: ContainerSnapshot;
  let client: MemoryQueueClient;

  const message = (Name: string, Type = QueueMessageType.Job): IQueueMessage => ({ Name, Type, CreatedAt: DateTime.now(), Persistent: false, Priority: 0 });
  const read = (name: string) => ({
    channels: client.getChannelForMessage(message(name)),
    deadLetter: client.getDeadLetterChannelForMessage(message(name)),
    maxRetries: client.getMaxRetriesForMessage(message(name)),
  });

  before(async () => {
    container = DI.snapshot();
    DI.clearCache();
    DI.register(RoutingConf).as(Configuration);
    await DI.resolve(Configuration);
    client = new MemoryQueueClient({ name: 'main', defaultQueueChannel: '/queue/default', defaultTopicChannel: '/topic/default', defaultQueueDeadLetterChannel: '/queue/default.dlq' } as never);
  });

  after(async () => {
    await DI.restore(container);
    DI.clearCache();
  });

  const defaults = { deadLetter: '/queue/default.dlq', maxRetries: undefined };

  it('reads a text and a list of texts', () => {
    expect(read('Text')).to.deep.equal({ channels: ['/queue/text'], ...defaults });
    expect(read('TextList')).to.deep.equal({ channels: ['/queue/a', '/queue/b'], ...defaults });
  });

  it('reads one object, whatever connection it names', () => {
    expect(read('One')).to.deep.equal({ channels: ['/queue/one'], deadLetter: '/queue/one.dlq', maxRetries: 0 });
    expect(read('OneOnOther')).to.deep.equal({ channels: ['/queue/one'], deadLetter: '/queue/one.dlq', maxRetries: 2 });
  });

  it('uses the default channel of the message type for an object without a channel and without a route', () => {
    expect(read('OneWithoutChannel')).to.deep.equal({ channels: ['/queue/default'], deadLetter: '/queue/default.dlq', maxRetries: 4 });
    expect(client.getChannelForMessage(message('OneWithoutChannel', QueueMessageType.Event))).to.deep.equal(['/topic/default']);
    expect(read('NoRoute')).to.deep.equal({ channels: ['/queue/default'], ...defaults });
    expect(client.getChannelForMessage(message('NoRoute', QueueMessageType.Event))).to.deep.equal(['/topic/default']);
  });

  it('reads from a list only the entries of this connection, the first that declares the option', () => {
    expect(read('List')).to.deep.equal({ channels: ['/queue/first', '/queue/default'], deadLetter: '/queue/second.dlq', maxRetries: 3 });
  });

  it('takes an empty channel as none', () => {
    expect(read('OneEmpty')).to.deep.equal({ channels: ['/queue/default'], ...defaults });
    expect(read('TextListEmpty')).to.deep.equal({ channels: ['/queue/default', '/queue/a'], ...defaults });
    expect(read('ListEmpty')).to.deep.equal({ channels: ['/queue/default'], ...defaults });
  });

  it('refuses a message that has no channel in its route and no default for its type', () => {
    const bare = new MemoryQueueClient({ name: 'main', defaultTopicChannel: '/topic/default' } as never);
    const missing = /OneWithoutChannel.*connection main.*defaultQueueChannel/;

    expect(() => bare.getChannelForMessage(message('OneWithoutChannel'))).to.throw(InvalidArgument, missing);
    expect(() => bare.getChannelForMessage(message('NoRoute'))).to.throw(InvalidArgument, /NoRoute/);
    expect(() => bare.getChannelForMessage(message('OneEmpty'))).to.throw(InvalidArgument, /OneEmpty/);
    expect(() => bare.getChannelForMessage(message('List'))).to.throw(InvalidArgument, /List/);
    expect(bare.getChannelForMessage(message('Text'))).to.deep.equal(['/queue/text']);
    expect(bare.getChannelForMessage(message('NoRoute', QueueMessageType.Event))).to.deep.equal(['/topic/default']);
  });

  it('has no channel for a list without an entry of this connection', () => {
    expect(read('ListOnOther')).to.deep.equal({ channels: [], ...defaults });
  });
});
