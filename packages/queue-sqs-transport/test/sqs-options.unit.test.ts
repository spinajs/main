import 'mocha';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { AutoinjectService, checkOptions, Configuration, FrameworkConfiguration, InvalidConfiguration, OptionsSchema } from '@spinajs/configuration';
import { DI, Injectable, NewInstance, PerInstanceCheck } from '@spinajs/di';
import { InternalLogger } from '@spinajs/internal-logger';
import { QueueClient, type IQueueConnectionOptions } from '@spinajs/queue';
import { SqsQueueClient, type ISqsConnectionOptions } from '../src/index.js';
import { resolveSqsClient } from './support/client.js';
import { STANDARD } from './support/recording-client.js';

const SECRET = 'hunter2-secret';
const DEFAULTS = { waitTimeSeconds: 20, maxMessages: 1, receiveErrorBackoffMs: 500, receiveErrorBackoffMaxMs: 10_000, retryMode: 'redrive' };

const entry = (options?: Record<string, unknown>, extra: Record<string, unknown> = {}): IQueueConnectionOptions => ({ service: 'SqsQueueClient', name: 'sqs', ...(options ? { options } : {}), ...extra });
const optionsOf = (options: Record<string, unknown>) => checkOptions(SqsQueueClient, entry(options)).options as Record<string, unknown>;

function refusal(options: Record<string, unknown>, extra: Record<string, unknown> = {}): InvalidConfiguration {
  try {
    checkOptions(SqsQueueClient, entry(options, extra), 'queue.connections.0');
  } catch (error) {
    if (error instanceof InvalidConfiguration) return error;
    throw error;
  }
  throw new Error('not refused');
}
const refusedPaths = (options: Record<string, unknown>, extra?: Record<string, unknown>) => refusal(options, extra).violations.map((v) => v.path.replace('queue.connections.0.', ''));

@PerInstanceCheck()
@Injectable(QueueClient)
@OptionsSchema({
  type: 'object',
  properties: { options: { type: 'object', default: {}, required: ['messageGroupId'], properties: { messageGroupId: { type: 'string', minLength: 1 }, waitTimeSeconds: { type: 'integer', default: 5 } } } },
})
class GroupedSqsClient extends SqsQueueClient {}

/** Every receive fails; the sleeps are recorded instead of waited for. */
class FailingSqsClient extends SqsQueueClient {
  public sleeps: number[] = [];

  public async failReceives(times: number): Promise<number[]> {
    sinon.stub(this.Sqs, 'send').rejects(new Error('no such queue'));
    const desc = { url: STANDARD, callback: () => Promise.resolve(), handlers: new Map(), running: true, controller: new AbortController(), exited: false };
    this.onSleep = () => {
      if (this.sleeps.length === times) this.stop(desc);
    };
    await this.pollLoop(desc);
    return this.sleeps;
  }

  protected onSleep: () => void = () => undefined;

  protected backoffSleep(ms: number): Promise<void> {
    this.sleeps.push(ms);
    this.onSleep();
    return Promise.resolve();
  }
}

@NewInstance()
class Connections {
  @AutoinjectService('queue.connections', QueueClient)
  public Clients: Map<string, SqsQueueClient>;
}

function conf(connections: unknown[]) {
  return class extends FrameworkConfiguration {
    protected loadSources(): void {
      this.Sources = [];
    }

    protected onLoad(): unknown {
      return { queue: { routing: {}, connections }, logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] } };
    }
  };
}

async function configure(connections: unknown[]): Promise<void> {
  DI.clearCache();
  DI.register(conf(connections)).as(Configuration);
  await DI.resolve(Configuration);
}

describe('sqs transport: connection options schema', () => {
  let warn: sinon.SinonStub;
  const undeclared = () =>
    warn
      .getCalls()
      .filter((c) => String(c.args[1]).includes('is not declared by the options schema'))
      .map((c) => (c.args[0] as { path: string }).path);

  beforeEach(() => {
    warn = sinon.stub(InternalLogger, 'warn');
  });

  afterEach(() => {
    sinon.restore();
    DI.clearCache();
  });

  it('fills the defaults of an entry with no options', () => {
    expect(checkOptions(SqsQueueClient, entry())).to.deep.equal({ service: 'SqsQueueClient', name: 'sqs', retryDelay: 0, options: DEFAULTS });
  });

  it('keeps zero where SQS and the backoff take it', () => {
    expect(optionsOf({ waitTimeSeconds: 0, visibilityTimeout: 0, receiveErrorBackoffMs: 0 })).to.deep.equal({ ...DEFAULTS, waitTimeSeconds: 0, visibilityTimeout: 0, receiveErrorBackoffMs: 0 });
  });

  it('reads the strings of environment variables as numbers', () => {
    expect(optionsOf({ waitTimeSeconds: '5', maxMessages: '10', visibilityTimeout: '120' })).to.include({ waitTimeSeconds: 5, maxMessages: 10, visibilityTimeout: 120 });
  });

  it('takes null, an unset environment variable, for what AWS or the route decides', () => {
    const unset = { region: null, endpoint: null, credentials: null, visibilityTimeout: null };
    const channels = { defaultQueueChannel: null, defaultTopicChannel: null, defaultQueueDeadLetterChannel: null };
    expect(checkOptions(SqsQueueClient, entry(unset, channels))).to.deep.include({ ...channels, options: { ...DEFAULTS, ...unset } });
  });

  it('requires a name', () => {
    expect(refusedPaths({}, { name: undefined })).to.deep.equal(['name']);
    expect(refusedPaths({}, { name: '' })).to.deep.equal(['name']);
  });

  const REFUSED: [string, unknown[]][] = [
    ['region', ['', {}]],
    ['endpoint', ['', 'not a url']],
    ['waitTimeSeconds', [-1, 21, 1.5, null]],
    ['maxMessages', [0, 11, null]],
    ['visibilityTimeout', [-1, 43_201]],
    ['receiveErrorBackoffMs', [-1, 2 ** 31, null]],
    ['receiveErrorBackoffMaxMs', [-1, 2 ** 31, null]],
    ['retryMode', ['both', null]],
  ];
  for (const [key, values] of REFUSED) {
    it(`refuses options.${key} out of its range`, () => {
      for (const value of values) expect(refusedPaths({ [key]: value }), JSON.stringify(value)).to.deep.equal([`options.${key}`]);
    });
  }

  it('refuses a negative retryDelay', () => {
    expect(refusedPaths({}, { retryDelay: -1 })).to.deep.equal(['retryDelay']);
  });

  it('passes a credential provider function on by reference', () => {
    const provider = () => Promise.resolve({ accessKeyId: 'a', secretAccessKey: 'b' });
    expect(optionsOf({ credentials: provider }).credentials).to.equal(provider);
  });

  it('refuses static credentials without both keys, and names no value', () => {
    expect(refusedPaths({ credentials: { accessKeyId: 'a' } })).to.include('options.credentials.secretAccessKey');

    const error = refusal({ credentials: { accessKeyId: null, secretAccessKey: SECRET, sessionToken: SECRET }, retryMode: SECRET }, { password: SECRET });
    expect(error.message).to.include('options.credentials.accessKeyId').and.to.include('options.retryMode');
    expect(JSON.stringify({ ...error, message: error.message })).to.not.include(SECRET);
  });

  it('warns about no key of the options interface, and about a misspelled one', () => {
    // Required<>: a key added to the interface has to be added here, and so declared.
    const every: Required<Omit<IQueueConnectionOptions, 'options'>> & { options: Required<ISqsConnectionOptions> } = {
      service: 'SqsQueueClient',
      name: 'every-key',
      clientId: 'c',
      login: 'l',
      password: 'p',
      host: 'h',
      port: 1,
      queue: 'q',
      defaultTopicChannel: STANDARD,
      defaultQueueChannel: STANDARD,
      defaultQueueDeadLetterChannel: STANDARD,
      reconnectDelay: 1,
      heartbeatIncoming: 1,
      heartbeatOutgoing: 1,
      connectionTimeout: 1,
      receiptTimeout: 1,
      debug: true,
      retryDelay: 1000,
      credentialProvider: 'Provider',
      options: { region: 'eu-central-1', endpoint: 'http://localhost:4566', credentials: { accessKeyId: 'a', secretAccessKey: 'b' }, waitTimeSeconds: 20, maxMessages: 5, visibilityTimeout: 120, receiveErrorBackoffMs: 1000, receiveErrorBackoffMaxMs: 30_000, retryMode: 'transport' },
    };
    expect(checkOptions(SqsQueueClient, every)).to.deep.equal(every);
    expect(undeclared()).to.deep.equal([]);

    checkOptions(SqsQueueClient, entry({}, { name: 'misspelled', defaultQueueChanel: STANDARD }));
    expect(undeclared()).to.deep.equal(['SqsQueueClient.defaultQueueChanel']);
  });

  it('gives a subclass its own option and default next to the inherited ones', () => {
    const grouped = checkOptions(GroupedSqsClient, entry({ messageGroupId: 'ledger' }));
    expect(grouped.options).to.deep.equal({ ...DEFAULTS, waitTimeSeconds: 5, messageGroupId: 'ledger' });
    expect(() => checkOptions(GroupedSqsClient, entry())).to.throw(InvalidConfiguration, /messageGroupId/);
    expect(() => checkOptions(GroupedSqsClient, entry({ messageGroupId: 'ledger', maxMessages: 11 }))).to.throw(InvalidConfiguration, /maxMessages/);
  });

  it('hands an option of a subclass without a schema on', () => {
    class PlainSubclass extends SqsQueueClient {}
    expect(checkOptions(PlainSubclass, entry({ messageGroupId: 'ledger' })).options).to.include({ messageGroupId: 'ledger' });
  });

  it('doubles the receive backoff from the default base, and raises a cap below the base to it', async () => {
    await configure([]);
    expect(await (await resolveSqsClient(FailingSqsClient, { name: 'defaults' })).failReceives(6)).to.deep.equal([500, 1000, 2000, 4000, 8000, 10_000]);
    expect(await (await resolveSqsClient(FailingSqsClient, { name: 'raised', options: { receiveErrorBackoffMs: 30_000 } })).failReceives(2)).to.deep.equal([30_000, 30_000]);
  });

  describe('queue.connections', () => {
    it('checks each entry, and builds one client per name however often it is resolved', async () => {
      const connections = [entry({ region: 'eu-central-1', maxMessages: '5' }), entry({ region: 'us-east-1' }, { name: 'sqs-us' })];
      await configure(connections);
      const first = await DI.resolve(Connections);
      const second = await DI.resolve(Connections);

      expect([...first.Clients.keys()]).to.deep.equal(['sqs', 'sqs-us']);
      expect(first.Clients.get('sqs')?.Options.options).to.deep.equal({ ...DEFAULTS, region: 'eu-central-1', maxMessages: 5 });
      expect(second.Clients.get('sqs')).to.equal(first.Clients.get('sqs'));
      expect(second.Clients.get('sqs-us')).to.equal(first.Clients.get('sqs-us'));
      expect(first.Clients.get('sqs')).to.not.equal(first.Clients.get('sqs-us'));
      expect(undeclared()).to.deep.equal([]);
    });

    it('refuses a bad entry with its path, name and class', async () => {
      await configure([entry({ region: 'eu-central-1' }), entry({ maxMessages: 11 }, { name: 'sqs-us' })]);
      let error: unknown;
      try {
        await DI.resolve(Connections);
      } catch (e) {
        error = e;
      }
      expect(error).to.be.instanceOf(InvalidConfiguration);
      expect((error as InvalidConfiguration).message)
        .to.include('queue.connections.1.options.maxMessages')
        .and.to.include('entry sqs-us, class SqsQueueClient');
    });
  });
});
