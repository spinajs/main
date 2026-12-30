import { createServer } from 'net';
import type { AddressInfo, Server } from 'net';
import { inspect } from 'util';
import { expect } from 'chai';
import { Redis } from 'ioredis';
import type { RedisOptions } from 'ioredis';
import { DI } from '@spinajs/di';
import { RedisSessionStore } from '../src/index.js';
import { bootStore, disposeStore } from './support.js';

const PASSWORD = 'pw-5f1c9d3e7a';
const user = { type: 'user', id: 'u-1' };

const printed = (value: unknown) => inspect(value, { depth: null, showHidden: true });

let options: RedisOptions | string;

/** The store over real ioredis: only that builds the errors under test. Two attempts, so a reconnect is covered too. */
class IoredisStore extends RedisSessionStore {
  public lines: string[] = [];

  public async resolve() {
    Object.defineProperty(this, 'Log', { value: { error: (...args: unknown[]) => this.lines.push(printed(args)) } });
    await super.resolve();
  }

  protected createClient(): Redis {
    return typeof options === 'string' ? new Redis(options) : new Redis({ ...options, retryStrategy: (times) => (times < 2 ? 1 : null) });
  }
}

const failureOf = (op: Promise<unknown>) =>
  op.then(
    () => undefined,
    (err: unknown) => err,
  );

describe('a Redis error shows no password', function () {
  this.timeout(30000);

  let server: Server;
  let refusal: string;

  before(async () => {
    server = createServer((socket) => {
      socket.on('error', () => undefined);
      socket.on('data', (data) => socket.write(`-${refusal}\r\n`.repeat(data.toString().match(/^\*\d+\r$/gm)?.length ?? 0)));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    await bootStore();
  });

  after(async () => {
    await disposeStore();
    await new Promise((resolve) => server.close(resolve));
  });

  afterEach(() => DI.uncache(IoredisStore));

  const OPS: [string, (store: RedisSessionStore) => Promise<unknown>][] = [
    ['restore', (s) => s.restore('s1')],
    ['listBySubject', (s) => s.listBySubject(user)],
    ['deleteBySubject', (s) => s.deleteBySubject(user)],
    ['truncate', (s) => s.truncate()],
  ];

  for (const [reply, text] of [
    ['a refused password', 'WRONGPASS invalid username-password pair or user is disabled.'],
    ['a server without AUTH', `ERR unknown command 'AUTH', with args beginning with: '${PASSWORD}' `],
  ]) {
    for (const [name, run] of OPS) {
      it(`${name}, ${reply}`, async () => {
        refusal = text;
        options = { host: '127.0.0.1', port: (server.address() as AddressInfo).port, password: PASSWORD };
        const store = await DI.resolve(IoredisStore);

        const first = await failureOf(run(store));
        const second = await failureOf(run(store));
        await store.dispose();

        expect(first).to.be.instanceOf(Error);
        expect((first as Error).message).to.contain(text.split(' ')[0]);
        expect(second).to.be.instanceOf(Error);
        expect(printed([first, second])).to.not.contain(PASSWORD);
        expect(store.lines).to.not.be.empty;
        expect(store.lines.join('\n')).to.not.contain(PASSWORD);
      });
    }
  }

  for (const host of [`redis://app:${PASSWORD}@redis.invalid`, `default:${PASSWORD}@redis.invalid`, `valkey://:${PASSWORD}@redis.invalid`, `redis://redis.invalid?password=${PASSWORD}`]) {
    it(`a URL in the place of the host: ${host.replace(PASSWORD, '...')}`, async () => {
      options = { host };
      const store = await DI.resolve(IoredisStore);

      const failure = await failureOf(store.restore('s1'));
      await store.dispose();

      expect(store.lines.join('\n')).to.contain('getaddrinfo').and.to.contain('redis.invalid').and.to.not.contain(PASSWORD);
      expect(failure).to.be.instanceOf(Error);
      expect(printed(failure)).to.not.contain(PASSWORD);
    });
  }

  it('a URL that cannot be read', async () => {
    options = `redis://:${PASSWORD}/x@127.0.0.1:6379`;

    const failure = await failureOf(DI.resolve(IoredisStore) as Promise<unknown>);

    expect(failure).to.be.instanceOf(Error);
    expect(printed(failure)).to.contain('Invalid URL').and.to.not.contain(PASSWORD);
  });
});
