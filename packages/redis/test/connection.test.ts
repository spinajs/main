import 'mocha';
import { randomBytes } from 'node:crypto';
import { expect } from 'chai';
import type { TestApp } from '@spinajs/testing';
import { ReplyError } from 'ioredis';
import type { Redis } from 'ioredis';
import sinon from 'sinon';
import { FakeRedis, array, bulk, error, int, ok } from '../src/testing/index.js';
import { SampleRedisConnection, printed, sampleApp } from './support.js';

const KEY = `key-${randomBytes(16).toString('hex')}`;
const PASSWORD = `pw-${randomBytes(16).toString('hex')}`;
const WRONGTYPE = 'WRONGTYPE Operation against a key holding the wrong kind of value';
const unknown = (name: string, args: string[], quote = "'") => error(`ERR unknown command ${quote}${name}${quote}, with args beginning with: ${args.map((arg) => `${quote}${arg}${quote} `).join('')}`);

const failureOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => undefined,
    (reason: unknown) => reason,
  );
const reached = (client: Redis, event: string): Promise<void> => new Promise((resolve) => client.once(event, () => resolve()));

describe('RedisConnection', function () {
  this.timeout(20_000);

  let fake: FakeRedis;
  let app: TestApp;
  let lines: string[];

  async function connect(redis: Record<string, unknown> = {}): Promise<SampleRedisConnection> {
    ({ app, lines } = await sampleApp({ host: '127.0.0.1', port: fake.port, ...redis }));
    return app.resolve(SampleRedisConnection);
  }

  beforeEach(async () => {
    fake = new FakeRedis();
    await fake.open();
  });

  afterEach(async () => {
    await app.dispose();
    await fake.close();
  });

  describe('options', () => {
    it('hands the configured options to ioredis and adds no time or retry limit', async () => {
      const { client } = await connect({ keyPrefix: 'app:', db: 3 });
      expect(client.options).to.include({ port: fake.port, keyPrefix: 'app:', db: 3, maxRetriesPerRequest: 20 });
      expect(client.options.commandTimeout).to.equal(undefined);
    });

    it('takes a url, which wins over the options it names', async () => {
      const { client } = await connect({ url: `redis://127.0.0.1:${fake.port}/2`, port: 1, db: 5, keyPrefix: 'app:' });
      expect(client.options).to.include({ port: fake.port, db: 2, keyPrefix: 'app:' });
    });
  });

  describe('errors', () => {
    it('a refused command rejects with the same class and message, without its arguments', async () => {
      fake.rule = (name) => (name === 'get' ? error(WRONGTYPE) : undefined);
      const connection = await connect();
      expect(await failureOf(connection.client.get(KEY)), 'ioredis attaches them').to.have.nested.property('command.args[0]', KEY);

      const failure = await failureOf(connection.run((client) => client.get(KEY)));
      expect(failure).to.be.instanceOf(ReplyError).with.property('message', WRONGTYPE);
      expect(printed(failure)).to.not.include(KEY);
    });

    for (const quote of ["'", '`']) {
      it(`an unknown command quoted in ${quote} loses the arguments Redis repeats`, async () => {
        fake.rule = (name, args) => (name === 'get' ? unknown(name, args, quote) : undefined);
        const connection = await connect();
        const failure = await failureOf(connection.run((client) => client.get(KEY)));
        expect(failure).to.have.property('message', `ERR unknown command ${quote}get${quote}, with args beginning with: <redacted>`);
        expect(printed(failure)).to.not.include(KEY);
      });
    }

    it('an unknown command loses arguments of several lines, such as the text of a script', async () => {
      fake.rule = (name, args) => (name === 'eval' ? unknown(name, args) : undefined);
      const connection = await connect();
      const failure = await failureOf(connection.run((client) => client.eval('local a = 1\nreturn a\n', 1, KEY)));
      expect(failure).to.have.property('message', "ERR unknown command 'eval', with args beginning with: <redacted>");
      expect(printed(failure)).to.not.include(KEY);
    });

    it('an error that cannot be changed is passed on as it is', async () => {
      const connection = await connect();
      const frozen = Object.freeze(new Error("ERR unknown command 'get', with args beginning with: 'k' "));
      expect(await failureOf(connection.run(() => Promise.reject(frozen)))).to.equal(frozen);
    });

    for (const [title, refuse] of [
      ['a wrong password', () => error('WRONGPASS invalid username-password pair or user is disabled.')],
      ['a server that does not know AUTH', (args: string[]) => unknown('auth', args)],
    ] as const) {
      it(`${title}: no log line and no failed command holds the password, on any attempt`, async () => {
        fake.rule = (name, args) => (name === 'auth' ? refuse(args) : undefined);
        const connection = await connect({ password: PASSWORD });
        for (let attempt = 0; attempt < 4; attempt++) {
          // Past run() on purpose: the error of a refused AUTH is clean for every command that waited for it.
          const failure = await failureOf(connection.client.get(KEY));
          expect(failure).to.be.instanceOf(ReplyError);
          expect(printed(failure)).to.not.include(PASSWORD);
        }
        expect(fake.seen.filter(([name]) => name === 'auth')).to.have.length.greaterThan(3);
        expect(lines).to.have.length(1);
        expect(lines[0]).to.include('Redis connection error').and.not.include(PASSWORD);
      });
    }

    it('a Sentinel that does not know AUTH: the log line does not hold its password', async () => {
      fake.rule = (name, args) => (name === 'auth' ? unknown(name, args) : undefined);
      const connection = await connect({ sentinels: [{ host: '127.0.0.1', port: fake.port }], name: 'main', sentinelPassword: PASSWORD });
      await reached(connection.client, 'error');
      expect(lines).to.have.length(1);
      expect(lines[0]).to.include('<redacted>').and.not.include(PASSWORD);
    });
  });

  describe('a password in the wrong place', () => {
    for (const host of [`default:${PASSWORD}@redis.invalid`, `valkey://:${PASSWORD}@redis.invalid`, `redis://:${PASSWORD} with a space@redis.invalid`, `redis://redis.invalid?password=${PASSWORD}`]) {
      it(`the log line of an unknown host does not hold it: ${host.replace(PASSWORD, '<password>')}`, async () => {
        const connection = await connect({ host });
        await reached(connection.client, 'error');
        expect(lines).to.have.length(1);
        expect(lines[0]).to.include('<redacted>').and.include('redis.invalid').and.not.include(PASSWORD);
      });
    }

    it('a url that cannot be read fails the start without it', async () => {
      const failure = await failureOf(connect({ url: `redis://:${PASSWORD}@127.0.0.1:port` }));
      expect(failure).to.have.property('message').that.includes('Invalid URL');
      expect(printed(failure)).to.not.include(PASSWORD);
    });
  });

  describe('transaction', () => {
    it('answers the replies in order', async () => {
      fake.rule = (name) => ({ multi: ok, set: '+QUEUED\r\n', incr: '+QUEUED\r\n', exec: array([ok, int(7)]) })[name];
      const connection = await connect();
      expect(await connection.transaction((multi) => multi.set(KEY, 'v').incr('n'))).to.deep.equal(['OK', 7]);
    });

    it('rejects with the first reply that is an error', async () => {
      fake.rule = (name) => ({ set: '+QUEUED\r\n', incr: '+QUEUED\r\n', exec: array([ok, error(WRONGTYPE)]) })[name];
      const connection = await connect();
      const failure = await failureOf(connection.transaction((multi) => multi.set(KEY, 'v').incr(KEY)));
      expect(failure).to.be.instanceOf(ReplyError).with.property('message', WRONGTYPE);
      expect(printed(failure)).to.not.include(KEY);
    });

    it('a refused MULTI keeps its previousErrors, without their arguments', async () => {
      fake.rule = (name, args) => ({ set: unknown('set', args), exec: error('EXECABORT Transaction discarded because of previous errors.') })[name];
      const connection = await connect();
      const failure = await failureOf(connection.transaction((multi) => multi.set(KEY, 'v')));
      expect(failure).to.have.nested.property('previousErrors[0].message', "ERR unknown command 'set', with args beginning with: <redacted>");
      expect(printed(failure)).to.not.include(KEY);
    });

    it('an aborted MULTI rejects', async () => {
      fake.rule = (name) => ({ set: '+QUEUED\r\n', exec: '*-1\r\n' })[name];
      const connection = await connect();
      expect(await failureOf(connection.transaction((multi) => multi.set(KEY, 'v')))).to.have.property('message', 'Redis transaction was aborted');
    });
  });

  describe('outages', () => {
    it('writes one line per outage, and another for the next one', async () => {
      let refused = true;
      fake.rule = (name) => {
        if (name === 'auth' && refused) return error('NOAUTH');
        return name === 'get' ? { close: bulk('v') } : undefined;
      };
      const { client } = await connect({ password: PASSWORD });
      for (let attempt = 0; attempt < 3; attempt++) await reached(client, 'reconnecting');
      expect(lines).to.have.length(1);

      refused = false;
      await reached(client, 'ready');
      refused = true;
      await client.get(KEY);
      for (let attempt = 0; attempt < 3; attempt++) await reached(client, 'reconnecting');
      expect(lines).to.have.length(2);
    });

    it('a duplicate is a connection of its own, with its own line', async () => {
      const connection = await connect();
      const subscriber = connection.duplicate({ autoResubscribe: false }, 'the subscriber is down');
      expect(subscriber.options).to.include({ port: fake.port, autoResubscribe: false });
      await Promise.all([reached(connection.client, 'ready'), reached(subscriber, 'ready')]);
      await fake.close();
      await Promise.all([reached(connection.client, 'error'), reached(subscriber, 'error')]);
      expect(lines).to.have.length(2);
      expect(lines.filter((line) => line.includes('the subscriber is down'))).to.have.length(1);
    });
  });

  describe('dispose', () => {
    const elapsed = async (work: Promise<unknown>): Promise<number> => {
      const start = performance.now();
      await work;
      return performance.now() - start;
    };

    it('sends QUIT on every connection', async () => {
      const connection = await connect();
      const subscriber = connection.duplicate({}, 'down');
      await Promise.all([reached(connection.client, 'ready'), reached(subscriber, 'ready')]);
      await connection.dispose();
      expect(fake.seen.filter(([name]) => name === 'quit')).to.have.length(2);
    });

    it('ends after a second when Redis does not answer, and fails the open commands', async () => {
      fake.rule = (name) => (name === 'get' || name === 'quit' ? '' : undefined);
      const connection = await connect();
      await reached(connection.client, 'ready');
      const open = failureOf(connection.run((client) => client.get(KEY)));
      expect(await elapsed(connection.dispose())).to.be.within(900, 1500);
      expect(await open).to.have.property('message', 'Connection is closed.');
    });

    it('does not wait when Redis is away', async () => {
      const connection = await connect();
      await reached(connection.client, 'ready');
      await fake.close();
      await reached(connection.client, 'error');
      const open = failureOf(connection.run((client) => client.get(KEY)));
      expect(await elapsed(connection.dispose())).to.be.lessThan(500);
      expect(await open).to.have.property('message', 'Connection is closed.');
    });

    it('fails the waiting and the later commands of a connection between two attempts to reconnect', async () => {
      const connection = await connect();
      await reached(connection.client, 'ready');
      await fake.close();
      for (let attempt = 0; attempt < 3; attempt++) await reached(connection.client, 'reconnecting');
      const waiting = failureOf(connection.run((client) => client.get(KEY)));
      expect(await elapsed(connection.dispose())).to.be.lessThan(500);
      expect(await waiting).to.have.property('message', 'Connection is closed.');
      expect(await failureOf(connection.run((client) => client.get(KEY)))).to.have.property('message', 'Connection is closed.');
      expect(lines).to.have.length(1);
    });

    // ioredis starts a timer of `disconnectTimeout` for it, which keeps the process alive.
    it('does not end a duplicate again that its user ended before', async () => {
      const connection = await connect();
      const subscriber = connection.duplicate({}, 'down');
      await Promise.all([reached(connection.client, 'ready'), reached(subscriber, 'ready')]);
      const ended = reached(subscriber, 'end');
      subscriber.disconnect();
      await ended;
      const timers = sinon.spy(globalThis, 'setTimeout');
      try {
        await connection.dispose();
        expect(timers.args.map(([, delay]) => delay)).to.not.include(subscriber.options.disconnectTimeout);
      } finally {
        timers.restore();
      }
    });

    it('can be called again', async () => {
      const connection = await connect();
      await reached(connection.client, 'ready');
      await connection.dispose();
      await connection.dispose();
      expect(fake.seen.filter(([name]) => name === 'quit')).to.have.length(1);
    });
  });
});
