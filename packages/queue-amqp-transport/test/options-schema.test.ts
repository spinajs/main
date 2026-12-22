import 'mocha';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { credentials, type ChannelModel, type Options } from 'amqplib';
import { AutoinjectService, checkOptions, Configuration, FrameworkConfiguration, InvalidConfiguration, OptionsSchema } from '@spinajs/configuration';
import { Constructor, DI, Injectable, PerInstanceCheck } from '@spinajs/di';
import { InternalLogger } from '@spinajs/internal-logger';
import { IQueueConnectionOptions, QueueClient } from '@spinajs/queue';

import { AmqpQueueClient, type IAmqpConnectionOptions } from '../src/index.js';
import { clientOptions } from './support/client-options.js';
import { fakeBroker, type FakeBroker } from './support/fake-broker.js';

const SECRET = 'planted-secret';
const ENTRY = { service: 'AmqpQueueClient', name: 'rabbit' };

// optional, and without a default in the schema
const OPTIONAL = ['port', 'login', 'password', 'clientId', 'credentialProvider', 'queue', 'defaultTopicChannel', 'defaultQueueChannel', 'defaultQueueDeadLetterChannel'];

let connections = 0;

/** Keeps the base's lifetime, so a second resolve of an entry finds the first client by its name. */
@PerInstanceCheck()
@Injectable(QueueClient)
@OptionsSchema({
  type: 'object',
  required: ['region'],
  properties: { region: { type: 'string' }, reconnectDelay: { type: 'integer', default: 30_000 } },
})
class RegionAmqpClient extends AmqpQueueClient {
  public Target: string | Options.Connect;

  protected createConnection(target: string | Options.Connect): Promise<ChannelModel> {
    connections++;
    this.Target = target;
    const channel = { on: () => channel, prefetch: () => Promise.resolve(), close: () => Promise.resolve() };
    const model = { on: () => model, createConfirmChannel: () => Promise.resolve(channel), createChannel: () => Promise.resolve(channel), close: () => Promise.resolve() };
    return Promise.resolve(model as never);
  }
}

class Producer {
  @AutoinjectService('queue.connections', QueueClient)
  public Connections: Map<string, AmqpQueueClient>;
}

class Consumer {
  @AutoinjectService('queue.connections', QueueClient)
  public Connections: Map<string, AmqpQueueClient>;
}

function refusal(options: Record<string, unknown>, type: Constructor<AmqpQueueClient> = AmqpQueueClient): InvalidConfiguration {
  try {
    checkOptions(type, options, 'queue.connections.0');
  } catch (e) {
    expect(e).to.be.instanceOf(InvalidConfiguration);
    return e as InvalidConfiguration;
  }
  throw new Error('not refused');
}

const refusedKeys = (options: Record<string, unknown>): string[] => refusal(options).violations.map((v) => v.path.replace('queue.connections.0.', ''));

describe('amqp transport - options schema', function () {
  this.timeout(15000);

  let warn: sinon.SinonStub;
  const unknownKeys = (): unknown[] =>
    warn
      .getCalls()
      .filter((c) => String(c.args[1]).includes('is not declared by the options schema'))
      .map((c): unknown => c.args[0]);

  beforeEach(() => {
    warn = sinon.stub(InternalLogger, 'warn');
  });

  afterEach(() => sinon.restore());

  it('fills every default, and leaves the port to the protocol of the host', () => {
    expect(clientOptions(ENTRY)).to.deep.equal({
      ...ENTRY,
      host: 'localhost',
      reconnectDelay: 5000,
      receiptTimeout: 5000,
      retryDelay: 0,
      options: { prefetch: 1, topicPrefix: '/topic/', vhost: '/', emitRetries: 3 },
    });
  });

  it('keeps an unset environment variable unset', () => {
    const checked = clientOptions({ ...ENTRY, login: undefined, password: undefined, port: undefined, host: undefined });
    expect(checked).to.include({ login: undefined, password: undefined, port: undefined, host: 'localhost' });
  });

  for (const key of OPTIONAL) {
    it(`takes a null ${key}, what a lazy config value may read as`, () => {
      expect(checkOptions(AmqpQueueClient, { ...ENTRY, [key]: null })).to.deep.equal({ ...clientOptions(ENTRY), [key]: null });
    });
  }

  it('coerces the text of environment variables', () => {
    const checked = checkOptions(AmqpQueueClient, { ...ENTRY, port: '5673', reconnectDelay: '10', options: { prefetch: '20', emitRetries: '0', heartbeat: '15', rejectUnauthorized: 'false' } });
    expect(checked).to.deep.include({ port: 5673, reconnectDelay: 10 });
    expect(checked.options).to.include({ prefetch: 20, emitRetries: 0, heartbeat: 15, rejectUnauthorized: false });
  });

  it('needs a name', () => {
    expect(refusedKeys({ service: 'AmqpQueueClient' })).to.deep.equal(['name']);
  });

  it('accepts the ends of each range', () => {
    const low = { port: 1, reconnectDelay: 0, receiptTimeout: 1, retryDelay: 0, options: { prefetch: 0, emitRetries: 0, heartbeat: 0 } };
    const high = { port: 65535, reconnectDelay: 2 ** 31 - 1, receiptTimeout: 2 ** 31 - 1, options: { prefetch: 65535, heartbeat: 65535 } };
    expect(clientOptions({ ...ENTRY, ...low })).to.deep.include({ ...low, options: { ...low.options, topicPrefix: '/topic/', vhost: '/' } });
    expect(clientOptions({ ...ENTRY, ...high })).to.include({ port: 65535, reconnectDelay: 2 ** 31 - 1, receiptTimeout: 2 ** 31 - 1 });
  });

  const outOfRange: Array<[key: string, options: Record<string, unknown>]> = [
    ['name', { name: '' }],
    ['host', { host: '' }],
    ['port', { port: 0 }],
    ['port', { port: 65536 }],
    ['name', { name: null }],
    ['host', { host: null }],
    ['reconnectDelay', { reconnectDelay: null }],
    ['receiptTimeout', { receiptTimeout: null }],
    ['retryDelay', { retryDelay: null }],
    ['options.prefetch', { options: { prefetch: null } }],
    ['options.vhost', { options: { vhost: null } }],
    ['reconnectDelay', { reconnectDelay: -1 }],
    ['reconnectDelay', { reconnectDelay: 2 ** 31 }],
    ['receiptTimeout', { receiptTimeout: 0 }],
    ['receiptTimeout', { receiptTimeout: 2 ** 31 }],
    ['retryDelay', { retryDelay: -1 }],
    ['options', { options: null }],
    ['options.prefetch', { options: { prefetch: -1 } }],
    ['options.prefetch', { options: { prefetch: 65536 } }],
    ['options.emitRetries', { options: { emitRetries: -1 } }],
    ['options.heartbeat', { options: { heartbeat: 65536 } }],
  ];

  for (const [key, options] of outOfRange) {
    it(`refuses ${JSON.stringify(options)}`, () => {
      expect(refusedKeys({ ...ENTRY, ...options })).to.deep.equal([key]);
    });
  }

  it('names the entry and the class of a refusal, never a value', () => {
    const error = refusal({ ...ENTRY, host: { url: `amqp://user:${SECRET}@broker` }, password: { secret: SECRET }, port: SECRET, options: { passphrase: [SECRET, SECRET] } });
    expect(error.message).to.include('entry rabbit').and.to.include('class AmqpQueueClient').and.to.include('queue.connections.0.password');
    expect(JSON.stringify({ ...error, message: error.message })).to.not.include(SECRET);
  });

  it('passes TLS material, credentials and functions on by reference', () => {
    const tls = { ca: [Buffer.from('ca')], cert: Buffer.from('cert'), key: Buffer.from('key'), credentials: credentials.external(), lookup: () => undefined };
    const { options } = clientOptions({ ...ENTRY, options: tls });
    expect((options.ca as Buffer[])[0]).to.equal(tls.ca[0]);
    expect(options.cert).to.equal(tls.cert);
    expect(options.key).to.equal(tls.key);
    expect((options.credentials as typeof tls.credentials).response()).to.deep.equal(tls.credentials.response());
    expect(options.lookup).to.equal(tls.lookup);
  });

  it('declares every key of a connection entry, the ones this transport ignores included', () => {
    const everyKey: Required<IQueueConnectionOptions> = {
      ...ENTRY,
      host: 'rabbitmq.internal',
      port: 5672,
      login: 'app',
      password: SECRET,
      clientId: 'app-1',
      queue: 'jobs',
      credentialProvider: 'VaultCredentials',
      defaultTopicChannel: '/topic/default',
      defaultQueueChannel: '/queue/default',
      defaultQueueDeadLetterChannel: '/queue/dead-letter',
      reconnectDelay: 1000,
      receiptTimeout: 1000,
      retryDelay: 1000,
      connectionTimeout: 1000,
      heartbeatIncoming: 0,
      heartbeatOutgoing: 0,
      debug: true,
      options: {},
    };
    clientOptions(everyKey);
    expect(unknownKeys()).to.deep.equal([]);
  });

  it('warns about a misspelled key, with a hint', () => {
    checkOptions(AmqpQueueClient, { ...ENTRY, reconectDelay: 10 }, 'queue.connections.0');
    expect(unknownKeys()).to.deep.equal([{ path: 'queue.connections.0.reconectDelay', service: 'AmqpQueueClient', entry: 'rabbit', suggestion: 'reconnectDelay' }]);
  });

  it('gives a subclass the options of the base and its own', () => {
    expect(refusal({ ...ENTRY, port: 0 }, RegionAmqpClient).violations.map((v) => v.path)).to.have.members(['queue.connections.0.port', 'queue.connections.0.region']);

    const checked = checkOptions(RegionAmqpClient, { ...ENTRY, region: 'eu' }) as unknown;
    expect(checked).to.deep.include({ region: 'eu', reconnectDelay: 30_000, receiptTimeout: 5000 });
    expect(unknownKeys()).to.deep.equal([]);
  });

  describe('through DI', () => {
    const brokers: FakeBroker[] = [];
    const clients = new Set<AmqpQueueClient>();

    async function configure(...entries: Record<string, unknown>[]): Promise<Configuration> {
      DI.clearCache();
      DI.register(
        class extends FrameworkConfiguration {
          protected loadSources(): void {
            this.Sources = [];
          }

          protected onLoad(): unknown {
            return { app: { name: 'billing' }, queue: { connections: entries }, logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] } };
          }
        },
      ).as(Configuration);
      return DI.resolve(Configuration);
    }

    async function broker(): Promise<FakeBroker> {
      const started = await fakeBroker(['open']);
      brokers.push(started);
      return started;
    }

    const keep = <T extends AmqpQueueClient>(client: T): T => {
      clients.add(client);
      return client;
    };

    beforeEach(() => {
      connections = 0;
    });

    afterEach(async () => {
      await Promise.all([...clients].map((c) => c.dispose()));
      clients.clear();
      await Promise.all(brokers.splice(0).map((b) => b.close()));
    });

    it('a configured entry connects with the coerced port and the defaults, and the configuration keeps its text', async () => {
      const { port } = await broker();
      const config = await configure({ ...ENTRY, host: '127.0.0.1', port: String(port) });
      const { Connections } = await DI.resolve(Producer);
      const client = keep(Connections.get('rabbit')!);

      expect(client.IsConnected).to.equal(true);
      expect(client.Options).to.deep.include({ port, reconnectDelay: 5000, clientId: 'billing-development-rabbit' });
      expect(config.get('queue.connections.0.port')).to.equal(String(port));
    });

    it('a misspelled key of a configured entry is logged once, though the factory checks the entry again', async () => {
      const { port } = await broker();
      await configure({ ...ENTRY, name: 'misspelled', host: '127.0.0.1', port, reconectDelay: 10 });
      keep((await DI.resolve(Producer)).Connections.get('misspelled')!);

      expect(unknownKeys()).to.deep.equal([{ path: 'queue.connections.0.reconectDelay', service: 'AmqpQueueClient', entry: 'misspelled', suggestion: 'reconnectDelay' }]);
    });

    it('DI.resolve() of the client with a partial entry gets the same defaults', async () => {
      const { port } = await broker();
      await configure();
      const client = keep(await DI.resolve(AmqpQueueClient, [{ name: 'watcher', host: `amqp://127.0.0.1:${port}` }]));

      expect(client.IsConnected).to.equal(true);
      expect(client.Options.options).to.deep.equal({ prefetch: 1, topicPrefix: '/topic/', vhost: '/', emitRetries: 3 });
    });

    /** The SASL PLAIN response of the handshake: NUL, user, NUL, password. */
    function loginSent(bytes: Buffer): string {
      const mechanism = 'PLAIN';
      const at = bytes.indexOf(mechanism) + mechanism.length;
      return bytes.toString('utf8', at + 4, at + 4 + bytes.readUInt32BE(at));
    }

    const logins: Array<[what: string, unset: Record<string, unknown>, given: Record<string, unknown>, sent: string]> = [
      ['login and password', { login: null, password: null }, {}, '\0guest\0guest'],
      ['password, with a login', { password: null }, { login: 'app' }, '\0app\0'],
      ['login, with a password', { login: null }, { password: 'app-pass' }, '\0\0app-pass'],
    ];

    for (const [what, unset, given, sent] of logins) {
      for (const scheme of ['', 'amqp://']) {
        it(`a null ${what} logs in as an absent one does (${scheme === '' ? 'plain' : 'url'} host)`, async () => {
          await configure();
          const login = async (extra: Record<string, unknown>) => {
            const { port, received } = await broker();
            const at = scheme === '' ? { host: '127.0.0.1', port } : { host: `${scheme}127.0.0.1:${port}` };
            keep(await DI.resolve(AmqpQueueClient, [{ name: 'watcher', ...at, ...given, ...extra }]));
            return loginSent(received());
          };

          expect({ absent: await login({}), null: await login(unset) }).to.deep.equal({ absent: sent, null: sent });
        });
      }
    }

    it('a null port and clientId give the defaults an absent one gives', async () => {
      const configured = async (entry: Record<string, unknown>) => {
        await configure({ service: 'RegionAmqpClient', name: 'regional', region: 'eu', port: null, clientId: null, ...entry });
        return keep((await DI.resolve(Producer)).Connections.get('regional') as RegionAmqpClient);
      };
      const plain = await configured({});
      const tls = await configured({ host: 'amqps://rabbitmq.internal' });

      expect(plain.Target).to.include({ hostname: 'localhost', port: 5672 });
      expect(tls.Target).to.include({ hostname: 'rabbitmq.internal', port: 5671 });
      expect(plain.ClientId).to.equal('regional');

      const { port } = await broker();
      const made = keep(await DI.resolve(AmqpQueueClient, [{ name: 'watcher', host: `amqp://127.0.0.1:${port}`, clientId: null }]));
      expect(made.ClientId).to.equal('billing-development-watcher');
    });

    it('two owners of one entry share one client, though each resolve checks a copy of its own', async () => {
      await configure({ service: 'RegionAmqpClient', name: 'shared', region: 'eu' });
      const first = keep((await DI.resolve(Producer)).Connections.get('shared')!);
      const second = keep((await DI.resolve(Consumer)).Connections.get('shared')!);

      expect(second).to.equal(first);
      expect(connections).to.equal(1);
      expect((first.Options as IAmqpConnectionOptions & { region: string }).region).to.equal('eu');
    });
  });
});
