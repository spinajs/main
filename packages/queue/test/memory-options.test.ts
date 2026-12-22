import { checkOptions, InvalidConfiguration, OptionsSchema } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { InternalLogger } from '@spinajs/internal-logger';
import * as chai from 'chai';
import * as sinon from 'sinon';
import type { IQueueConnectionOptions } from '../src/index.js';
import { MemoryBroker, MemoryQueueClient } from '../src/testing/index.js';
import { bootClient, brokerName } from './support/memory-harness.js';

const expect = chai.expect;

const ENTRY: IQueueConnectionOptions = { service: 'MemoryQueueClient', name: 'memory' };

@OptionsSchema({ type: 'object', required: ['latency'], properties: { latency: { type: 'integer', minimum: 0 } } })
class SlowMemoryQueueClient extends MemoryQueueClient {}

function refusal(entry: object, type: typeof MemoryQueueClient = MemoryQueueClient): InvalidConfiguration {
  try {
    checkOptions(type, { ...ENTRY, ...entry }, 'queue.connections.0');
  } catch (err) {
    if (err instanceof InvalidConfiguration) return err;
    throw err;
  }
  throw new Error('not refused');
}

describe('MemoryQueueClient options', function () {
  this.timeout(60000);

  afterEach(async () => {
    sinon.restore();
    await DI.dispose();
    DI.clearCache();
  });

  it('gives a client built in code the defaults, also with partial options', () => {
    expect(new MemoryQueueClient(ENTRY).Options.options).to.deep.equal({ broker: 'default', deferred: false });
    expect(new MemoryQueueClient({ ...ENTRY, options: { deferred: true } }).Options.options).to.deep.equal({ broker: 'default', deferred: true });
    expect(ENTRY).to.not.have.property('options');
  });

  it('reads a string from an environment variable as a boolean or a number', () => {
    const client = new MemoryQueueClient({ ...ENTRY, retryDelay: '250' as never, options: { deferred: 'true' } });
    expect(client.Deferred).to.equal(true);
    expect(client.Options.retryDelay).to.equal(250);
  });

  it('takes a null channel, as an unset one', () => {
    const client = new MemoryQueueClient({ ...ENTRY, defaultQueueDeadLetterChannel: null as never });
    expect(client.Options.defaultQueueDeadLetterChannel).to.equal(null);
  });

  it('checks the entry of queue.connections', async () => {
    const broker = brokerName('options');
    const client = await bootClient({ broker, deferred: 'true' as never });
    expect(client.Deferred).to.equal(true);
    MemoryBroker.drop(broker);
  });

  for (const [title, entry, path] of [
    ['a deferred that is no boolean', { options: { deferred: 'later' } }, 'options.deferred'],
    ['a null broker', { options: { broker: null } }, 'options.broker'],
    ['null options', { options: null }, 'options'],
    ['a negative retryDelay', { retryDelay: -1 }, 'retryDelay'],
    ['a channel that is an object', { defaultQueueChannel: {} }, 'defaultQueueChannel'],
  ] as const) {
    it(`refuses ${title} and names its key`, () => {
      expect(refusal(entry).violations.map((v) => v.path)).to.deep.equal([`queue.connections.0.${path}`]);
    });
  }

  it('never puts a value of the entry into the error', () => {
    const err = refusal({ password: 'hunter2-secret', options: { deferred: 'later-secret' } });
    expect(err.message).to.contain('MemoryQueueClient').and.not.contain('secret');
    expect(JSON.stringify(err.violations)).to.not.contain('secret');
  });

  it('applies to a subclass, which adds options of its own', () => {
    const latency = { latency: 5 };
    expect(new SlowMemoryQueueClient({ ...ENTRY, ...latency }).Options).to.deep.include({ latency: 5, options: { broker: 'default', deferred: false } });
    expect(refusal({}, SlowMemoryQueueClient).violations.map((v) => v.path)).to.deep.equal(['queue.connections.0.latency']);
  });

  it('does not warn about the entry of another transport with its service swapped, only about a key no connection has', () => {
    const warn = sinon.stub(InternalLogger, 'warn');
    const swapped: Required<IQueueConnectionOptions> = {
      ...ENTRY,
      clientId: 'billing',
      login: 'app',
      password: 'secret',
      host: 'wss://mq.example.com/ws',
      port: 5672,
      queue: 'q',
      options: { broker: 'test', deferred: true, prefetch: 10 },
      defaultTopicChannel: '/topic/test',
      defaultQueueChannel: '/queue/test',
      defaultQueueDeadLetterChannel: '/queue/test.dlq',
      reconnectDelay: 5000,
      heartbeatIncoming: 0,
      heartbeatOutgoing: 0,
      connectionTimeout: 1000,
      receiptTimeout: 1000,
      debug: true,
      retryDelay: 1000,
      credentialProvider: 'brokerCredentials',
    };
    checkOptions(MemoryQueueClient, swapped, 'queue.connections.0');
    expect(warn.args).to.deep.equal([]);

    checkOptions(MemoryQueueClient, { ...ENTRY, retryDelai: 5 }, 'queue.connections.0');
    expect(warn.args.map(([fields]: unknown[]) => fields)).to.deep.equal([{ path: 'queue.connections.0.retryDelai', service: 'MemoryQueueClient', entry: 'memory', suggestion: 'retryDelay' }]);
  });
});
