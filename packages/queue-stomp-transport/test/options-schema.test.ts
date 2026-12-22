import { AutoinjectService, checkOptions, Configuration, ConfigVar, FrameworkConfiguration, InvalidConfiguration, OptionsSchema } from '@spinajs/configuration';
import { DI, Injectable, PerInstanceCheck } from '@spinajs/di';
import { InternalLogger } from '@spinajs/internal-logger';
import { IQueueConnectionOptions, QueueClient } from '@spinajs/queue';
import { expect } from 'chai';
import _ from 'lodash';
import * as sinon from 'sinon';
import Stomp from '@stomp/stompjs';

import { StompQueueClient } from '../src/connection.js';
import '../src/connection-factory.js';

const PASSWORD = 'made-up-passcode';
const TOKEN = 'made-up-token';
const HOST = 'ws://broker:61614/ws';
const MINIMAL = { service: 'StompQueueClient', name: 'main', host: HOST };

const DEFAULTS = {
  ...MINIMAL,
  reconnectDelay: 5000,
  heartbeatIncoming: 4000,
  heartbeatOutgoing: 4000,
  connectionTimeout: 10000,
  retryDelay: 0,
  debug: false,
  options: { maxReconnectDelay: 60000, receiptTimeout: 5000, emitReconnectTimeout: 60000, emitRetries: 3, prefetch: 1, virtualTopics: false },
};

// Required<>: a key added to IQueueConnectionOptions has to be declared here, and so in the schema
const EVERY_KEY: Required<IQueueConnectionOptions> = {
  ...MINIMAL,
  port: 61614,
  queue: 'jobs',
  login: 'orders',
  password: PASSWORD,
  clientId: 'orders-production',
  credentialProvider: 'brokerCredentials',
  defaultQueueChannel: '/queue/orders',
  defaultTopicChannel: '/topic/orders',
  defaultQueueDeadLetterChannel: '/queue/orders.dlq',
  reconnectDelay: 0,
  heartbeatIncoming: 0,
  heartbeatOutgoing: 0,
  connectionTimeout: 0,
  receiptTimeout: 8000,
  retryDelay: 1000,
  debug: true,
  options: {
    clientIdSuffix: 'replica-1',
    receiptTimeout: 3000,
    emitReconnectTimeout: 0,
    emitRetries: 0,
    maxReconnectDelay: 1,
    prefetch: 4,
    virtualTopics: true,
    reconnectDelay: 10,
    heartbeatIncoming: 0,
    heartbeatOutgoing: 0,
    connectionTimeout: 0,
    splitLargeFrames: true,
    maxWebSocketChunkSize: 8192,
    webSocketFactory: () => undefined,
    beforeConnect: null,
    connectHeaders: { login: 'orders' },
  },
};

function refusal(entry: object): InvalidConfiguration {
  try {
    checkOptions(StompQueueClient, entry, 'queue.connections.0');
  } catch (err) {
    if (err instanceof InvalidConfiguration) return err;
    throw err;
  }
  throw new Error('not refused');
}

const refusedPaths = (entry: object): string[] => refusal(entry).violations.map((v) => v.path.replace('queue.connections.0.', ''));

describe('stomp transport - options schema', () => {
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

  it('fills every default', () => {
    expect(checkOptions(StompQueueClient, MINIMAL)).to.deep.equal(DEFAULTS);
  });

  it('keeps every legal key without a warning', () => {
    expect(checkOptions(StompQueueClient, EVERY_KEY)).to.deep.equal(EVERY_KEY);
    expect(unknownKeys()).to.deep.equal([]);
  });

  it('warns about a misspelled key of the entry', () => {
    checkOptions(StompQueueClient, { ...MINIMAL, reconectDelay: 10 }, 'queue.connections.0');
    expect(unknownKeys()).to.deep.equal([{ path: 'queue.connections.0.reconectDelay', service: 'StompQueueClient', entry: 'main', suggestion: 'reconnectDelay' }]);
  });

  for (const [what, entry, path] of [
    ['a missing host', { name: 'main' }, 'host'],
    ['an empty host', { ...MINIMAL, host: '' }, 'host'],
    ['a missing name', { host: HOST }, 'name'],
    ['an options value that is not an object', { ...MINIMAL, options: 'prefetch=4' }, 'options'],
  ] as const) {
    it(`refuses ${what}`, () => {
      expect(refusedPaths(entry)).to.deep.equal([path]);
    });
  }

  const TOO_LONG = 2 ** 31;
  const refusedValues: Array<[path: string, values: unknown[]]> = [
    ['reconnectDelay', [-1, TOO_LONG, null, 'soon']],
    ['heartbeatIncoming', [-1, TOO_LONG]],
    ['heartbeatOutgoing', [-1, TOO_LONG]],
    ['connectionTimeout', [-1, TOO_LONG]],
    ['receiptTimeout', [0, TOO_LONG]],
    ['retryDelay', [-1, 0.5]],
    ['debug', ['yes', null]],
    ['options.receiptTimeout', [0, TOO_LONG]],
    ['options.emitReconnectTimeout', [-1, TOO_LONG]],
    ['options.emitRetries', [-1, 1.5]],
    ['options.maxReconnectDelay', [0, -5, Number.NaN, Number.POSITIVE_INFINITY, TOO_LONG]],
    ['options.prefetch', [0, -2, 1.5, 'many', null, '', '  ']],
    ['options.virtualTopics', ['yes', null]],
    ['options.reconnectDelay', [-1]],
    ['options.connectionTimeout', [-1]],
  ];
  for (const [path, values] of refusedValues) {
    it(`refuses ${path} of ${values.map((v) => (typeof v === 'string' ? `'${v}'` : String(v))).join(', ')}`, () => {
      expect(values.map((value) => refusedPaths(_.set({ ...MINIMAL }, path, value)))).to.deep.equal(values.map(() => [path]));
    });
  }

  it('converts strings from environment variables', () => {
    const entry: object = { ...MINIMAL, reconnectDelay: '250', debug: 'true', options: { prefetch: '8', virtualTopics: 'false', maxReconnectDelay: '900' } };
    expect(checkOptions(StompQueueClient, entry)).to.deep.equal({ ...DEFAULTS, reconnectDelay: 250, debug: true, options: { ...DEFAULTS.options, prefetch: 8, maxReconnectDelay: 900 } });
  });

  it('takes an unset variable for an optional text key', () => {
    const unset = ['login', 'password', 'clientId', 'credentialProvider', 'defaultQueueChannel', 'defaultTopicChannel', 'defaultQueueDeadLetterChannel'];
    const checked = checkOptions<IQueueConnectionOptions>(StompQueueClient, { ...MINIMAL, ...Object.fromEntries(unset.map((key) => [key, new ConfigVar(() => undefined)])), options: { clientIdSuffix: null } });
    expect(new StompQueueClient(checked).ClientId).to.equal('main');
    expect(() => checkOptions(StompQueueClient, { ...MINIMAL, ...Object.fromEntries(unset.map((key) => [key, undefined])) })).to.not.throw();
  });

  it('sends login and passcode only when they are set', async () => {
    class Refused extends Error {}
    class ConfigProbe extends StompQueueClient {
      public config: Stomp.StompConfig;

      protected override createClient(config: Stomp.StompConfig): Stomp.Client {
        this.config = config;
        throw new Refused();
      }
    }
    const headersFor = async (entry: object): Promise<Stomp.StompHeaders | undefined> => {
      const client = new ConfigProbe(checkOptions(ConfigProbe, { ...MINIMAL, ...entry }));
      Object.defineProperty(client, 'Log', { value: { info: () => undefined } });
      await client.resolve().catch((err: unknown) => {
        if (!(err instanceof Refused)) throw err;
      });
      return client.config.connectHeaders;
    };

    expect(await headersFor({ login: null, password: undefined })).to.deep.equal({ 'client-id': 'main' });
    expect(await headersFor({ login: 'orders', password: PASSWORD })).to.deep.equal({ 'client-id': 'main', login: 'orders', passcode: PASSWORD });
  });

  it('never quotes a secret in a refusal', () => {
    const error = refusal({ ...MINIMAL, host: { url: `ws://user:${PASSWORD}@broker/ws?token=${TOKEN}` }, password: { value: PASSWORD }, options: { prefetch: TOKEN } });
    expect(error.violations.map((v) => v.path)).to.have.length(3);
    expect(JSON.stringify([error.message, error.violations, error])).to.not.include(PASSWORD).and.not.include(TOKEN);
  });

  describe('in the container', () => {
    @PerInstanceCheck()
    @Injectable(QueueClient)
    @OptionsSchema({
      type: 'object',
      required: ['region'],
      properties: { region: { type: 'string' }, reconnectDelay: { type: 'integer', default: 100 }, options: { type: 'object', default: {}, properties: { emitRetries: { type: 'integer', default: 1 } } } },
    })
    class RegionalStompClient extends StompQueueClient {
      public async resolve(): Promise<void> {}
    }

    class Holder {
      @AutoinjectService('queue.connections', QueueClient)
      public Connections: Map<string, QueueClient>;
    }

    async function boot(connections: object[]): Promise<void> {
      DI.clearCache();
      DI.register(
        class extends FrameworkConfiguration {
          protected loadSources(): void {
            this.Sources = [];
          }

          protected onLoad(): unknown {
            return { queue: { connections, routing: {} }, logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] } };
          }
        },
      ).as(Configuration);
      await DI.resolve(Configuration);
    }

    after(() => {
      DI.unregister(RegionalStompClient);
      DI.clearCache();
    });

    it('applies the schema of a subclass on top, its defaults first', async () => {
      await boot([{ service: 'RegionalStompClient', name: 'eu', host: HOST, region: 'eu-1' }]);
      const { Connections } = await DI.resolve(Holder);

      expect(Connections.get('eu')?.Options).to.deep.equal({ ...DEFAULTS, service: 'RegionalStompClient', name: 'eu', region: 'eu-1', reconnectDelay: 100, options: { ...DEFAULTS.options, emitRetries: 1 } });
      expect(unknownKeys()).to.deep.equal([]);
    });

    it('gives one client per connection name, although each resolve checks a new copy of the entry', async () => {
      const entry = { service: 'RegionalStompClient', host: HOST, region: 'eu-1' };
      await boot([
        { ...entry, name: 'a' },
        { ...entry, name: 'b' },
      ]);
      const first = (await DI.resolve(Holder)).Connections;
      class SecondHolder extends Holder {}
      const second = (await DI.resolve(SecondHolder)).Connections;

      expect(first).to.not.equal(second);
      expect(second.get('a')).to.equal(first.get('a'));
      expect(second.get('b')).to.equal(first.get('b'));
      expect(first.get('a')).to.not.equal(first.get('b'));
    });

    it('names the path, the entry and the class of a refused entry, and builds no client', async () => {
      const resolve = sinon.stub(StompQueueClient.prototype, 'resolve').resolves();
      await boot([{ service: 'StompQueueClient', name: 'main', password: PASSWORD, options: { prefetch: 0 } }]);

      const error = await Promise.resolve()
        .then(() => DI.resolve(Holder))
        .catch((err: unknown) => err);

      expect(error).to.be.instanceOf(InvalidConfiguration);
      const { message } = error as InvalidConfiguration;
      expect(message).to.include('queue.connections.0.host').and.include('queue.connections.0.options.prefetch').and.include('entry main, class StompQueueClient').and.not.include(PASSWORD);
      expect(resolve.called).to.equal(false);
    });

    it('checks the options given to DI.resolve() in the shipped factory', async () => {
      sinon.stub(StompQueueClient.prototype, 'resolve').resolves();
      await boot([]);

      const client = await DI.resolve(StompQueueClient, [{ ...MINIMAL, clientId: 'mine' }]);
      expect(client.Options).to.deep.equal({ ...DEFAULTS, clientId: 'mine' });

      const error = await DI.resolve(StompQueueClient, [{ service: 'StompQueueClient', name: 'main' }]).then(
        () => undefined,
        (err: unknown) => err,
      );
      expect(error).to.be.instanceOf(InvalidConfiguration);
    });
  });
});
