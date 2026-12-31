import 'mocha';
import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import { expect } from 'chai';
import { cache } from '@spinajs/cache';
import { DI, Injectable, NewInstance } from '@spinajs/di';
import { Log, LogTarget } from '@spinajs/log';
import type { ICommonTargetOptions, ILogEntry } from '@spinajs/log';
import { FakeRedis, error } from '@spinajs/redis/testing';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import '../src/index.js';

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

  async function boot(shared: Record<string, unknown>, extra: Record<string, unknown> = {}): Promise<void> {
    app = await createTestApp({
      config: {
        cache: { redis: { host: '127.0.0.1', port: fake.port }, breaker: { failures: 100 }, caches: { shared }, ...extra },
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
      },
    });
    ({ lines } = DI.resolve(Log, ['cache']).addTarget({ name: 'Lines', type: 'CacheRedisLineTarget' }, { level: 'trace' }) as CacheRedisLineTarget);
  }

  beforeEach(() => fake.open());
  afterEach(async () => {
    await app.dispose();
    await fake.close();
  });

  const unknown = (name: string, args: string[]) => error(`ERR unknown command '${name}', with args beginning with: ${args.map((arg) => `'${arg}' `).join('')}`);

  it('an outage is one warning, also over many attempts to reconnect', async () => {
    await boot({ store: 'RedisCacheStore' });
    await cache('shared').get('k');
    await fake.close();
    for (let read = 0; read < 4; read++) expect(await cache('shared').get(`k${read}`)).to.equal(undefined);
    const outage = lines.filter((line) => line.includes('cache calls read misses until it is back'));
    expect(outage).to.have.length(1);
    expect(outage[0]).to.include("level: 'WARN'");
  });

  it('no line holds a key or a tag when Redis does not know a command', async () => {
    fake.rule = (command, args) => (['evalsha', 'eval', 'publish', 'del'].includes(command) ? unknown(command, args) : undefined);
    await boot({ store: 'RedisCacheStore' }, { bus: 'RedisTagBus' });
    await cache('shared').get(SECRET);
    await cache('shared').delete(SECRET);
    await cache('shared').invalidate([SECRET]);
    expect(lines.filter((line) => line.includes('unknown command'))).to.have.length.greaterThan(3);
    expect(lines.filter((line) => line.includes(SECRET))).to.deep.equal([]);
  });
});
