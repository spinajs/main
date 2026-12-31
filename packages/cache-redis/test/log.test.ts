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
const VALUE = `value-${randomBytes(16).toString('hex')}`;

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
        cache: { redis: { host: '127.0.0.1', port: fake.port }, breaker: { failures: 100 }, caches: { shared } },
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

  // Redis puts a space for each line break of an argument.
  const unknown = (name: string, args: string[]) => error(`ERR unknown command '${name}', with args beginning with: ${args.map((arg) => `'${arg.replace(/[\r\n]/g, ' ')}' `).join('')}`);

  it('an outage is one warning, also over many attempts to reconnect', async () => {
    await boot({ store: 'RedisCacheStore' });
    await cache('shared').get('k');
    await fake.close();
    for (let read = 0; read < 4; read++) expect(await cache('shared').get(`k${read}`)).to.equal(undefined);
    const outage = lines.filter((line) => line.includes('cache calls read misses until it is back'));
    expect(outage).to.have.length(1);
    expect(outage[0]).to.include("level: 'WARN'");
  });

  it('no line holds a key, a tag or a value when Redis does not know a command', async () => {
    fake.rule = (command, args) => (['evalsha', 'eval', 'publish', 'del', 'set'].includes(command) ? unknown(command, args) : undefined);
    await boot({ store: 'RedisCacheStore' });
    await cache('shared').get(SECRET);
    await cache('shared').set('k', VALUE, { ttl: '1m' });
    await cache('shared').delete(SECRET);
    await cache('shared').invalidate([SECRET]);
    expect(lines.filter((line) => line.includes('unknown command'))).to.have.length.greaterThan(4);
    // A stored value travels in base64, on the last line of the entry.
    const [, , entry] = fake.seen.find(([command]) => command === 'set')!;
    const stored = entry.slice(entry.lastIndexOf('\n') + 1);
    expect(Buffer.from(stored, 'base64').toString()).to.include(VALUE);
    expect(lines.filter((line) => [SECRET, VALUE, stored].some((text) => line.includes(text)))).to.deep.equal([]);
  });
});
