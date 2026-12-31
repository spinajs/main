import 'mocha';
import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import { expect } from 'chai';
import { DI, Injectable, NewInstance } from '@spinajs/di';
import { Log, LogTarget } from '@spinajs/log';
import type { ICommonTargetOptions, ILogEntry } from '@spinajs/log';
import '@spinajs/email-verification/register-schema';
import { FakeRedis, array, bulk, error, int } from '@spinajs/redis/testing';
import type { Reply, Rule } from '@spinajs/redis/testing';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { ReplyError } from 'ioredis';
import { RedisEmailVerificationStore } from '../src/index.js';
import { SILENT } from './support.js';

const secret = (name: string) => `${name}-${randomBytes(16).toString('hex')}`;
const DOMAIN = `${secret('ev')}.test`;
const SOURCE = secret('source');
const ORIGIN = `block|https://lists.example/block.txt?token=${secret('lt')}`;
const PASSWORD = secret('pw');
const SECRETS = [DOMAIN, SOURCE, ORIGIN, PASSWORD];

const EXECABORT = 'EXECABORT Transaction discarded because of previous errors.';
const WRONGTYPE = 'WRONGTYPE Operation against a key holding the wrong kind of value';
const QUEUED = '+QUEUED\r\n';

const OPS: Record<string, (store: RedisEmailVerificationStore) => Promise<unknown>> = {
  getVerdict: (s) => s.getVerdict('dns', DOMAIN),
  setVerdict: (s) => s.setVerdict('dns', DOMAIN, { result: 'refuse', reason: 'null_mx', checkedAt: 1 }, 60),
  loadLists: (s) => s.loadLists(),
  listVersion: (s) => s.listVersion(),
  getMeta: (s) => s.getMeta(`sync:${SOURCE}:origin`),
  setMeta: (s) => s.setMeta(`sync:${SOURCE}:origin`, ORIGIN),
};
const LIST_WRITES: typeof OPS = {
  upsertEntries: (s) => s.upsertEntries([{ domain: DOMAIN, kind: 'block', source: SOURCE }]),
  removeEntries: (s) => s.removeEntries('block', [DOMAIN], SOURCE),
  replaceSource: (s) => s.replaceSource(SOURCE, 'block', [DOMAIN]),
  'replaceSource to empty': (s) => s.replaceSource(SOURCE, 'block', []),
};

const refusal = (name: string) => `ERR unknown command '${name}', with args beginning with: `;
/** The reply that repeats the arguments; only the index of the sources is answered, so loadLists reaches a set. */
const refuse = (name: string, args: string[]): Reply | undefined => {
  if (args[0] === 'ev:lists' && name === 'smembers') return array([bulk(`block:${SOURCE}`)]);
  return error(refusal(name) + args.map((arg) => `'${arg}' `).join(''));
};
const REFUSED = new Set(['get', 'set', 'smembers', 'sadd', 'srem', 'del', 'rename']);

const printed = (value: unknown): string => inspect(value, { depth: null, showHidden: true });
const leaks = (text: string): string[] => SECRETS.filter((value) => text.includes(value));

/** Keeps each line as text: an error that is cleaned after it was logged must not look clean here. */
@NewInstance()
@Injectable('EmailVerificationRedisLineTarget')
class EmailVerificationRedisLineTarget extends LogTarget<ICommonTargetOptions> {
  public readonly lines: string[] = [];

  public write(entry: ILogEntry): void {
    this.lines.push(printed(entry.Variables));
  }
}

describe('what a failing Redis leaves in the errors and the log of the store', () => {
  const fake = new FakeRedis();
  let app: TestApp;
  let lines: string[];

  async function failure(op: (store: RedisEmailVerificationStore) => Promise<unknown>, rule: Rule, redis: Record<string, unknown> = {}): Promise<Error> {
    fake.rule = rule;
    app = await createTestApp({
      config: {
        emailVerification: { enabled: true, store: 'RedisEmailVerificationStore', redis: { host: '127.0.0.1', port: fake.port, ...redis } },
        logger: SILENT,
      },
    });
    ({ lines } = DI.resolve(Log, ['email-verification']).addTarget({ name: 'Lines', type: 'EmailVerificationRedisLineTarget' }, { level: 'trace' }) as EmailVerificationRedisLineTarget);
    const store = await app.resolve(RedisEmailVerificationStore);
    const reason: unknown = await op(store).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(reason).to.be.instanceOf(ReplyError);
    return reason as Error;
  }

  before(() => fake.open());
  after(() => fake.close());
  afterEach(() => app.dispose());

  for (const [name, op] of Object.entries(OPS)) {
    it(`${name}: a refused command rejects without its arguments`, async () => {
      const err = await failure(op, (command, args) => (REFUSED.has(command) ? refuse(command, args) : undefined));
      expect(err.message).to.match(/^ERR unknown command '\w+', with args beginning with: <redacted>$/);
      expect(leaks(printed(err))).to.deep.equal([]);
    });
  }

  for (const [name, op] of Object.entries(LIST_WRITES)) {
    it(`${name}: a refused transaction rejects without the arguments of its commands`, async () => {
      const err = await failure(op, (command, args) => {
        if (command === 'exec') return error(EXECABORT);
        return REFUSED.has(command) ? refuse(command, args) : undefined;
      });
      expect(err).to.have.property('message', EXECABORT);
      expect(err).to.have.nested.property('previousErrors[0].message').that.includes('<redacted>');
      expect(leaks(printed(err))).to.deep.equal([]);
    });

    it(`${name}: a command that fails in EXEC rejects`, async () => {
      const err = await failure(op, (command) => ({ exec: array([error(WRONGTYPE)]), sadd: QUEUED, srem: QUEUED, del: QUEUED, incr: QUEUED, pexpire: QUEUED })[command]);
      expect(err).to.have.property('message', WRONGTYPE);
      expect(leaks(printed(err))).to.deep.equal([]);
    });
  }

  it('replaceSource: a swap that fails deletes the temporary set and rejects with the error of the swap', async () => {
    let swapping = false;
    const err = await failure(LIST_WRITES.replaceSource, (command) => {
      if (command === 'rename') swapping = true;
      if (command === 'exec') return swapping ? error(EXECABORT) : array([int(1), int(1)]);
      if (command === 'del') return error('READONLY');
      return ['sadd', 'pexpire', 'persist', 'incr', 'rename'].includes(command) ? QUEUED : undefined;
    });
    expect(err).to.have.property('message', EXECABORT);
    const swap = fake.seen.findLast(([command]) => command === 'rename');
    expect(fake.seen.at(-1)).to.deep.equal(['del', swap?.[1]]);
  });

  it('a refused password is in no error and no log line', async () => {
    const err = await failure(OPS.getVerdict, (command, args) => (command === 'auth' ? refuse(command, args) : undefined), { password: PASSWORD });
    expect(err.message).to.include('<redacted>');
    expect(leaks(printed(err))).to.deep.equal([]);
    expect(lines).to.have.length(1);
    expect(lines[0]).to.include('Redis connection error');
    expect(leaks(lines[0])).to.deep.equal([]);
  });
});
