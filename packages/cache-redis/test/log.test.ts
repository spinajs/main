import 'mocha';
import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import { expect } from 'chai';
import { cache } from '@spinajs/cache';
import { DI, Injectable, NewInstance } from '@spinajs/di';
import { Log, LogTarget } from '@spinajs/log';
import type { ICommonTargetOptions, ILogEntry } from '@spinajs/log';
import { FakeRedis, array, bulk, error, int } from '@spinajs/redis/testing';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { RedisTagBus } from '../src/index.js';
import { until } from './support.js';

const PASSWORD = `pw-${randomBytes(16).toString('hex')}`;
const SECRET = `secret-${randomBytes(16).toString('hex')}`;

/** Keeps each line as text: an error that is cleaned after it was logged must not look clean here. */
@NewInstance()
@Injectable('CacheRedisLineTarget')
class CacheRedisLineTarget extends LogTarget<ICommonTargetOptions> {
  public readonly lines: string[] = [];

  public write(entry: ILogEntry): void {
    this.lines.push(inspect(entry.Variables, { depth: null, showHidden: true }));
  }
}

describe('what a failing Redis leaves in the log', () => {
  const fake = new FakeRedis();
  let app: TestApp;
  let lines: string[];

  async function boot(shared: Record<string, unknown>): Promise<void> {
    app = await createTestApp({
      config: {
        cache: { redis: { host: '127.0.0.1', port: fake.port, password: PASSWORD }, breaker: { failures: 100 }, caches: { shared } },
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
      },
    });
    ({ lines } = DI.resolve(Log, ['cache']).addTarget({ name: 'Lines', type: 'CacheRedisLineTarget' }, { level: 'trace' }) as CacheRedisLineTarget);
  }

  before(() => fake.open());
  after(() => fake.close());
  afterEach(() => app.dispose());

  const unknown = (name: string, args: string[]) => error(`ERR unknown command '${name}', with args beginning with: ${args.map((arg) => `'${arg}' `).join('')}`);

  for (const [name, shared] of [
    ['RedisCacheStore', { store: 'RedisCacheStore' }],
    ['a TieredCacheStore', { store: 'TieredCacheStore', lower: 'RedisCacheStore' }],
  ] as const) {
    it(`${name}: no line holds the password while Redis refuses it, on any attempt`, async () => {
      fake.rule = (command, args) => (command === 'auth' ? unknown(command, args) : undefined);
      await boot(shared);
      for (let read = 0; read < 4; read++) expect(await cache('shared').get(`k${read}`)).to.equal(undefined);
      // One per read, and one for each of the two connections: the second listens for messages.
      expect(lines).to.have.length(6);
      expect(lines.filter((line) => line.includes(PASSWORD))).to.deep.equal([]);
    });
  }

  it('no line holds a key or a tag when Redis does not know a command', async () => {
    fake.rule = (command, args) => (['evalsha', 'eval', 'publish', 'del'].includes(command) ? unknown(command, args) : undefined);
    await boot({ store: 'RedisCacheStore' });
    await cache('shared').get(SECRET);
    await cache('shared').delete(SECRET);
    await cache('shared').invalidate([SECRET]);
    expect(lines.filter((line) => line.includes('unknown command'))).to.have.length.greaterThan(3);
    expect(lines.filter((line) => line.includes(SECRET))).to.deep.equal([]);
  });

  it('a message on the bump channel that is not a list of bumps is logged with its text, cut to 200 characters', async () => {
    fake.rule = (command, [channel]) =>
      command === 'subscribe' ? array([bulk('subscribe'), bulk(channel), int(1)]) + array([bulk('message'), bulk(channel), bulk('x'.repeat(250))]) : undefined;
    await boot({ store: 'RedisCacheStore' });
    (await app.resolve(RedisTagBus)).subscribe(() => undefined);
    await until(() => lines.some((line) => line.includes(`'${'x'.repeat(199)}…'`)));
  });
});
