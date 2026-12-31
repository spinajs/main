import { expect } from 'chai';
import { DateTime } from 'luxon';
import { join, resolve } from 'node:path';
import { InvalidArgument } from '@spinajs/exceptions';
import {
  DURATION_PATTERN,
  POSITIVE_DURATION_PATTERN,
  arrayOrEmpty,
  asNonEmptyString,
  escapeJsonPointer,
  escapeRegExp,
  formUrlEncode,
  idText,
  isObjectLike,
  isRetryableHttpStatus,
  matchesNamePattern,
  numberOrNull,
  omitUndefined,
  packageLibDir,
  packageLibDirs,
  parseDuration,
  readCappedText,
  redactError,
  retryAfterMs,
  safeDecodeURIComponent,
  sameInstant,
  stringItems,
  tryStringify,
  unescapeJsonPointer,
} from '../src/index.js';

describe('shared type and value helpers', () => {
  it('isObjectLike accepts every non-null object, arrays included', () => {
    expect(isObjectLike({})).to.be.true;
    expect(isObjectLike([])).to.be.true;
    expect(isObjectLike(new Date())).to.be.true;
    expect(isObjectLike(null)).to.be.false;
    expect(isObjectLike('x')).to.be.false;
    expect(isObjectLike(() => 1)).to.be.false;
  });

  it('asNonEmptyString keeps only non-empty strings', () => {
    expect(asNonEmptyString('a')).to.eq('a');
    expect(asNonEmptyString('')).to.be.undefined;
    expect(asNonEmptyString(1)).to.be.undefined;
  });

  it('numberOrNull maps null and undefined to null and converts the rest', () => {
    expect(numberOrNull(null)).to.be.null;
    expect(numberOrNull(undefined)).to.be.null;
    expect(numberOrNull('42')).to.eq(42);
    expect(numberOrNull(0)).to.eq(0);
  });

  it('idText reads strings, safe integers and bigints', () => {
    expect(idText('a')).to.eq('a');
    expect(idText(12)).to.eq('12');
    expect(idText(12n)).to.eq('12');
    expect(idText(1.5)).to.be.undefined;
    expect(idText(2 ** 60)).to.be.undefined;
    expect(idText(null)).to.be.undefined;
  });
});

describe('shared array helpers', () => {
  it('arrayOrEmpty gives the array or an empty one', () => {
    const list = [1];
    expect(arrayOrEmpty(list)).to.eq(list);
    expect(arrayOrEmpty(undefined)).to.deep.eq([]);
    expect(arrayOrEmpty('x')).to.deep.eq([]);
    expect(arrayOrEmpty({ length: 1 })).to.deep.eq([]);
  });

  it('stringItems keeps the strings and falls back for a non-array', () => {
    expect(stringItems(['a', 1, 'b', null])).to.deep.eq(['a', 'b']);
    expect(stringItems('a')).to.deep.eq([]);
    expect(stringItems(undefined, ['*'])).to.deep.eq(['*']);
    expect(stringItems([], ['*'])).to.deep.eq([]);
  });

  it('omitUndefined drops undefined values only', () => {
    const copy = omitUndefined({ a: 1, b: undefined, c: null, d: 0 });
    expect(copy).to.deep.eq({ a: 1, c: null, d: 0 });
    expect('b' in copy).to.be.false;
  });
});

describe('shared string helpers', () => {
  it('safeDecodeURIComponent decodes, or returns the text when it is not percent-encoding', () => {
    expect(safeDecodeURIComponent('a%20b')).to.eq('a b');
    expect(safeDecodeURIComponent('%E0%A4%A')).to.eq('%E0%A4%A');
  });

  it('escapeRegExp makes the text match itself, including a slash', () => {
    const text = 'a.b*c+d?e^f$g{h}i(j)k|l[m]n\\o/p';
    expect(escapeRegExp(text)).to.eq('a\\.b\\*c\\+d\\?e\\^f\\$g\\{h\\}i\\(j\\)k\\|l\\[m\\]n\\\\o\\/p');
    expect(new RegExp(`^${escapeRegExp(text)}$`).test(text)).to.be.true;
    expect(new RegExp(`^${escapeRegExp(text)}$`, 'u').test(text)).to.be.true;
  });

  it('formUrlEncode encodes a space as plus and reserved characters as percent escapes', () => {
    expect(formUrlEncode('a b&c=d/é')).to.eq('a+b%26c%3Dd%2F%C3%A9');
    expect(formUrlEncode('')).to.eq('');
  });

  it('matchesNamePattern takes an exact name or a trailing star prefix', () => {
    expect(matchesNamePattern(['audit.*'], 'audit.purge')).to.be.true;
    expect(matchesNamePattern(['audit.*'], 'other')).to.be.false;
    expect(matchesNamePattern(['a.b'], 'a.b')).to.be.true;
    expect(matchesNamePattern(['a.b'], 'a.bc')).to.be.false;
    expect(matchesNamePattern(['*'], 'anything')).to.be.true;
    expect(matchesNamePattern([], 'x')).to.be.false;
  });

  it('redactError redacts raw and encoded secrets, longest first, and drops the cause', () => {
    const err = new Error('failed for https://x/?t=a%20b with a b', { cause: new Error('a b') });
    err.name = 'MailError a b';
    const out = redactError(err, ['a b', ''], '***') as Error;
    expect(out).to.be.instanceOf(Error).and.not.eq(err);
    expect(out.message).to.eq('failed for https://x/?t=*** with ***');
    expect(out.name).to.eq('MailError ***');
    expect(out.cause).to.be.undefined;
  });

  it('redactError returns the error itself when there is no secret to redact', () => {
    const err = new Error('x');
    expect(redactError(err, undefined)).to.eq(err);
    expect(redactError(err, [''])).to.eq(err);
    expect(redactError('plain', ['plain'])).to.be.instanceOf(Error);
    expect((redactError('plain', ['plain']) as Error).message).to.eq('[redacted]');
  });
});

describe('shared json helpers', () => {
  it('tryStringify answers undefined where JSON.stringify throws', () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(tryStringify({ a: 1 })).to.eq('{"a":1}');
    expect(tryStringify(cycle)).to.be.undefined;
    expect(tryStringify(1n)).to.be.undefined;
    expect(tryStringify(undefined)).to.be.undefined;
  });

  it('escapes and unescapes JSON Pointer segments in the order RFC 6901 gives', () => {
    expect(escapeJsonPointer('a/b~c')).to.eq('a~1b~0c');
    expect(escapeJsonPointer(3)).to.eq('3');
    expect(unescapeJsonPointer('a~1b~0c')).to.eq('a/b~c');
    expect(unescapeJsonPointer('~01')).to.eq('~1');
    expect(unescapeJsonPointer(escapeJsonPointer('~1/~0'))).to.eq('~1/~0');
  });
});

describe('shared date helpers', () => {
  it('sameInstant compares moments, and two absent values are equal', () => {
    const a = DateTime.fromMillis(1000);
    expect(sameInstant(a, DateTime.fromMillis(1000, { zone: 'utc' }))).to.be.true;
    expect(sameInstant(a, DateTime.fromMillis(1001))).to.be.false;
    expect(sameInstant(undefined, undefined)).to.be.true;
    expect(sameInstant(a, undefined)).to.be.false;
    expect(sameInstant(undefined, a)).to.be.false;
  });

  it('parseDuration reads numbers and unit text', () => {
    expect(parseDuration(1500)).to.eq(1500);
    expect(parseDuration('500ms')).to.eq(500);
    expect(parseDuration('10s')).to.eq(10_000);
    expect(parseDuration(' 5 M ')).to.eq(300_000);
    expect(parseDuration('2h')).to.eq(7_200_000);
    expect(parseDuration('1d')).to.eq(86_400_000);
    expect(parseDuration('1w')).to.eq(604_800_000);
    expect(parseDuration('1.5s')).to.eq(1500);
  });

  it('parseDuration refuses bad numbers and text, naming the field', () => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, '', '10', '1y', 's']) {
      expect(() => parseDuration(bad, 'ttl')).to.throw(InvalidArgument, 'ttl');
    }
    try {
      parseDuration('x', 'ttl');
    } catch (e) {
      expect((e as InvalidArgument).fieldName).to.eq('ttl');
    }
  });

  it('the duration patterns accept what parseDuration reads, the positive one without a zero amount', () => {
    // a JSON schema validator compiles a pattern with the u flag
    const any = new RegExp(DURATION_PATTERN, 'u');
    const positive = new RegExp(POSITIVE_DURATION_PATTERN, 'u');
    for (const text of ['500ms', '500MS', '10s', ' 5 M ', '1.5h', '0.05s', '10d', '1w']) {
      expect(() => parseDuration(text), text).to.not.throw();
      expect([any.test(text), positive.test(text)], text).to.deep.eq([true, true]);
    }
    for (const text of ['0s', '0.0h', ' 00 ms ']) {
      expect(parseDuration(text), text).to.eq(0);
      expect([any.test(text), positive.test(text)], text).to.deep.eq([true, false]);
    }
    for (const text of ['', '10', '1y', 's', '-1s', '.5s', '1.s', '5m 3s']) {
      expect(() => parseDuration(text), text).to.throw(InvalidArgument);
      expect([any.test(text), positive.test(text)], text).to.deep.eq([false, false]);
    }
  });
});

describe('shared http helpers', () => {
  it('retryAfterMs reads delta seconds, a list and an HTTP date', () => {
    expect(retryAfterMs('2')).to.eq(2000);
    expect(retryAfterMs(1.5)).to.eq(1500);
    expect(retryAfterMs(['3', '9'])).to.eq(3000);
    expect(retryAfterMs('0')).to.eq(0);
    expect(retryAfterMs('-5')).to.eq(0);
    const now = Date.parse('2030-01-01T00:00:00Z');
    expect(retryAfterMs('Tue, 01 Jan 2030 00:00:10 GMT', now)).to.eq(10_000);
    expect(retryAfterMs('Mon, 31 Dec 2029 23:59:00 GMT', now)).to.eq(0);
  });

  it('retryAfterMs gives undefined for no usable value', () => {
    for (const bad of [undefined, null, '', '   ', 'soon', true, {}]) {
      expect(retryAfterMs(bad)).to.be.undefined;
    }
  });

  it('isRetryableHttpStatus retries no response and the gateway statuses', () => {
    expect(isRetryableHttpStatus(undefined)).to.be.true;
    for (const s of [429, 502, 503, 504]) expect(isRetryableHttpStatus(s)).to.be.true;
    for (const s of [200, 400, 401, 404, 500]) expect(isRetryableHttpStatus(s)).to.be.false;
    expect(isRetryableHttpStatus(500, [500])).to.be.true;
    expect(isRetryableHttpStatus(429, [500])).to.be.false;
  });

  it('readCappedText reads a body within the cap, and throws the overflow error past it', async () => {
    const body = (...chunks: string[]) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (const c of chunks) controller.enqueue(new TextEncoder().encode(c));
          controller.close();
        },
      });
    expect(await readCappedText({ body: body('ab', 'cd') }, 4, () => new Error('big'))).to.eq('abcd');
    expect(await readCappedText({ body: null }, 4, () => new Error('big'))).to.eq('');
    let error: unknown;
    try {
      await readCappedText({ body: body('ab', 'cde') }, 4, () => new RangeError('big'));
    } catch (e) {
      error = e;
    }
    expect(error).to.be.instanceOf(RangeError);
  });
});

describe('packageLibDirs', () => {
  const saved = process.env.WORKSPACE_ROOT_PATH;
  afterEach(() => {
    if (saved === undefined) delete process.env.WORKSPACE_ROOT_PATH;
    else process.env.WORKSPACE_ROOT_PATH = saved;
  });

  it('gives the lib folder under the workspace root and under its parent', () => {
    process.env.WORKSPACE_ROOT_PATH = resolve('sandbox', 'app');
    expect(packageLibDirs('audit', 'migrations')).to.deep.eq([
      resolve('sandbox', 'app', 'node_modules', '@spinajs', 'audit', 'lib', 'migrations'),
      resolve('sandbox', 'node_modules', '@spinajs', 'audit', 'lib', 'migrations'),
    ]);
    expect(packageLibDir('audit', 'models')).to.eq(join(resolve('sandbox', 'app'), 'node_modules', '@spinajs', 'audit', 'lib', 'models'));
  });

  it('falls back to the working directory', () => {
    delete process.env.WORKSPACE_ROOT_PATH;
    expect(packageLibDir('x', 'a')).to.eq(resolve(process.cwd(), 'node_modules', '@spinajs', 'x', 'lib', 'a'));
  });
});
