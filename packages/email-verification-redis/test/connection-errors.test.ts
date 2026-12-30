import { createServer } from 'node:net';
import type { AddressInfo, Server } from 'node:net';
import { inspect } from 'node:util';
import { DI } from '@spinajs/di';
import { expect } from 'chai';
import { Redis } from 'ioredis';
import type { RedisOptions } from 'ioredis';
import { RedisEmailVerificationStore } from '../src/index.js';
import { bootStore, disposeStore } from './support.js';

const PASSWORD = 'pw-5f1c9d3e7a';
const printed = (value: unknown) => inspect(value, { depth: null, showHidden: true });

let options: RedisOptions | string;

/** The store over real ioredis: only that builds the errors under test. Two attempts, so a reconnect is covered too. */
class IoredisStore extends RedisEmailVerificationStore {
  public lines: string[] = [];

  public async resolve(): Promise<void> {
    Object.defineProperty(this, 'Log', { value: { error: (...args: unknown[]) => this.lines.push(printed(args)) } });
    await super.resolve();
  }

  protected createClient(): Redis {
    return typeof options === 'string' ? new Redis(options) : new Redis({ ...options, retryStrategy: (times) => (times < 2 ? 1 : null) });
  }
}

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

  async function failures(): Promise<[unknown[], string]> {
    const store = await DI.resolve(IoredisStore);
    const errors: unknown[] = [];
    for (const run of [() => store.getVerdict('dns', 'a.com'), () => store.upsertEntries([{ kind: 'block', source: 's', domain: 'a.com' }])]) {
      await run().then(
        () => expect.fail('the operation must fail'),
        (err: unknown) => errors.push(err),
      );
    }
    await store.dispose();
    return [errors, store.lines.join('\n')];
  }

  for (const [reply, text] of [
    ['a refused password', 'WRONGPASS invalid username-password pair or user is disabled.'],
    ['a server without AUTH', `ERR unknown command 'AUTH', with args beginning with: '${PASSWORD}' `],
  ]) {
    it(reply, async () => {
      refusal = text;
      options = { host: '127.0.0.1', port: (server.address() as AddressInfo).port, password: PASSWORD };

      const [errors, lines] = await failures();

      expect(printed(errors)).to.contain(text.split(' ')[0]).and.to.not.contain(PASSWORD);
      expect(lines).to.contain(text.split(' ')[0]).and.to.not.contain(PASSWORD);
    });
  }

  for (const host of [`redis://app:${PASSWORD}@redis.invalid`, `default:${PASSWORD}@redis.invalid`]) {
    it(`a URL in the place of the host: ${host.replace(PASSWORD, '...')}`, async () => {
      options = { host };

      const [errors, lines] = await failures();

      expect(printed(errors)).to.not.contain(PASSWORD);
      expect(lines).to.contain('getaddrinfo').and.to.contain('redis.invalid').and.to.not.contain(PASSWORD);
    });
  }

  it('a URL that cannot be read', async () => {
    options = `redis://:${PASSWORD}/x@127.0.0.1:6379`;

    const failure = await failures().catch((err: unknown) => err);

    expect(printed(failure)).to.contain('Invalid URL').and.to.not.contain(PASSWORD);
  });
});
