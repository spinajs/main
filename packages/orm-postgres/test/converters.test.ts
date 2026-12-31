/* eslint-disable @typescript-eslint/no-explicit-any */
import { expect } from 'chai';
import 'mocha';
import { DateTime } from 'luxon';
import { InvalidArgument } from '@spinajs/exceptions';
import { IColumnDescriptor, JsonValueConverter } from '@spinajs/orm';

import { PostgresDatetimeValueConverter } from '../src/converters.js';
import { utcTypeParser } from '../src/index.js';

const col = (Type: string) => ({ Type }) as IColumnDescriptor;

describe('JsonValueConverter with node-postgres', () => {
  const c = new JsonValueConverter();

  it('passes through what node-postgres already parsed from json/jsonb', () => {
    expect(c.fromDB({ a: 1 })).to.deep.equal({ a: 1 });
    expect(c.fromDB([1, 2])).to.deep.equal([1, 2]);
    expect(c.fromDB(5)).to.equal(5);
    expect(c.fromDB(true)).to.equal(true);
    expect(c.fromDB(null)).to.equal(null);
  });

  it('reads a JSON string value as that string', () => {
    expect(c.fromDB('plain')).to.equal('plain');
  });

  it('still parses JSON text from a TEXT column', () => {
    expect(c.fromDB('{"a":1}')).to.deep.equal({ a: 1 });
  });
});

describe('PostgresDatetimeValueConverter', () => {
  const c = new PostgresDatetimeValueConverter();
  const warsaw = DateTime.fromISO('2026-07-01T12:00:00.123', { zone: 'Europe/Warsaw' });

  it('writes an instant as UTC ISO with milliseconds, whatever the value zone', () => {
    expect(c.toDB(warsaw, undefined, col('timestamptz'))).to.equal('2026-07-01T10:00:00.123Z');
    expect(c.toDB(new Date('2026-07-01T10:00:00.123Z'), undefined, col('timestamp'))).to.equal('2026-07-01T10:00:00.123Z');
    expect(c.toDB(warsaw, undefined, undefined)).to.equal('2026-07-01T10:00:00.123Z');
    expect(c.toDB('2026-07-01T12:00:00.123+02:00', undefined, col('timestamptz'))).to.equal('2026-07-01T10:00:00.123Z');
  });

  it('keeps the calendar day for a date column, numbers for numeric columns and null', () => {
    expect(c.toDB(warsaw, undefined, col('date'))).to.equal('2026-07-01');
    expect(c.toDB(warsaw, undefined, col('int8'))).to.equal(warsaw.toUnixInteger());
    expect(c.toDB(null, undefined, col('timestamptz'))).to.equal(null);
  });

  it('leaves an unset value unset, so the insert takes the column default', () => {
    expect(c.toDB(undefined, undefined, col('timestamptz'))).to.equal(undefined);
  });

  it('keeps a DateTime the app assigned as it is (zone included)', () => {
    expect((c.fromDB(warsaw) as DateTime).toISO()).to.equal(warsaw.toISO());
  });

  it('keeps the dehydrate formats of the shared converter', () => {
    expect(c.toDB(warsaw, undefined, col('timestamptz'), undefined, { dateTimeFormat: 'iso' } as any)).to.equal('2026-07-01T10:00:00.123Z');
    expect(c.toDB(warsaw, undefined, col('timestamptz'), undefined, { dateTimeFormat: 'unix' } as any)).to.equal(warsaw.toUnixInteger());
  });

  it('reads an instant as a UTC DateTime with the same milliseconds', () => {
    const read = c.fromDB(new Date('2026-07-01T10:00:00.123Z')) as DateTime;
    expect(read.zoneName).to.equal('UTC');
    expect(read.toMillis()).to.equal(Date.parse('2026-07-01T10:00:00.123Z'));
    expect((c.fromDB('2026-07-01 10:00:00.123') as DateTime).toISO()).to.equal('2026-07-01T10:00:00.123Z');
    expect(c.fromDB(null)).to.equal(null);
  });
});

describe('utcTypeParser', () => {
  it('reads DATE as UTC midnight of its calendar day', () => {
    expect((utcTypeParser(1082)('2026-10-15') as Date).toISOString()).to.equal('2026-10-15T00:00:00.000Z');
  });

  it('reads a legacy TIMESTAMP (no zone) as UTC', () => {
    expect((utcTypeParser(1114)('2026-07-01 10:00:00.123') as Date).toISOString()).to.equal('2026-07-01T10:00:00.123Z');
  });

  describe('in a zone east of UTC', () => {
    // pg-types reads a timestamp without zone in the process zone; a machine on UTC would hide that.
    const zone = process.env.TZ;
    before(() => {
      process.env.TZ = 'Asia/Tokyo';
    });
    after(() => {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    });

    it('reads each element of a timestamp[] and a date[] as the scalar type reads it', () => {
      expect(utcTypeParser(1114)('2026-07-01 10:00:00.123')).to.deep.equal(new Date('2026-07-01T10:00:00.123Z'));
      expect(utcTypeParser(1115)('{"2026-07-01 10:00:00.123",NULL,infinity,-infinity}')).to.deep.equal([new Date('2026-07-01T10:00:00.123Z'), null, Infinity, -Infinity]);
      expect(utcTypeParser(1115)('{{"2026-07-01 10:00:00"},{"0044-03-15 12:00:00 BC"}}')).to.deep.equal([[new Date('2026-07-01T10:00:00.000Z')], [utcTypeParser(1114)('0044-03-15 12:00:00 BC')]]);
      expect(utcTypeParser(1182)('{2026-10-15,NULL}')).to.deep.equal([new Date('2026-10-15T00:00:00.000Z'), null]);
      expect(utcTypeParser(1185)('{"2026-07-01 12:00:00.123+02"}')).to.deep.equal([new Date('2026-07-01T10:00:00.123Z')]);
    });
  });

  it('leaves timestamptz and other types to pg-types', () => {
    expect((utcTypeParser(1184)('2026-07-01 12:00:00.123+02') as Date).toISOString()).to.equal('2026-07-01T10:00:00.123Z');
    expect(utcTypeParser(23)('42')).to.equal(42);
  });
});

describe('PostgresDatetimeValueConverter and an invalid instant', () => {
  const c = new PostgresDatetimeValueConverter();
  const expiresAt = (Type: string) => ({ Name: 'ExpiresAt', Type }) as IColumnDescriptor;
  const notAnInstant: Array<[string, () => unknown]> = [
    ['DateTime.invalid', () => DateTime.invalid('test')],
    ['Invalid Date', () => new Date(NaN)],
    ['NaN', () => NaN],
    ['Infinity', () => Infinity],
    ['-Infinity', () => -Infinity],
  ];

  for (const [label, make] of notAnInstant) {
    it(`${label} throws naming the column for a timestamptz, a date and an int8 column`, () => {
      const write = (Type: string, unit: 'seconds' | 'milliseconds') => () => {
        c.toDB(make(), undefined, expiresAt(Type), { unit });
      };
      expect(write('timestamptz', 'seconds')).to.throw(InvalidArgument, /^column ExpiresAt: .* is not a valid instant$/);
      expect(write('date', 'seconds')).to.throw(InvalidArgument, /^column ExpiresAt: .* is not a valid instant$/);
      expect(write('int8', 'milliseconds')).to.throw(InvalidArgument, /^column ExpiresAt: .* is not a valid instant$/);
    });
  }

  it('undefined stays undefined (DEFAULT) and null writes NULL', () => {
    expect(c.toDB(undefined, undefined, expiresAt('timestamptz'), { unit: 'seconds' })).to.eq(undefined);
    expect(c.toDB(null, undefined, expiresAt('timestamptz'), { unit: 'seconds' })).to.eq(null);
  });
});

describe('PostgresDatetimeValueConverter and a stored value that is no valid datetime', () => {
  const c = new PostgresDatetimeValueConverter();
  const TIMESTAMP = 1114;
  const TIMESTAMPTZ = 1184;

  for (const text of ['infinity', '-infinity', '294276-12-31 00:00:00']) {
    it(`${text} reads as null, and as an invalid DateTime under unreadable: 'invalid'`, () => {
      for (const oid of [TIMESTAMP, TIMESTAMPTZ]) {
        const value = utcTypeParser(oid)(text);
        expect(c.fromDB(value)).to.equal(null);
        expect(c.fromDB(value, undefined, { unreadable: 'invalid' })!.isValid).to.equal(false);
      }
    });
  }

  it("NULL stays null under unreadable: 'invalid'", () => {
    expect(c.fromDB(null, undefined, { unreadable: 'invalid' })).to.equal(null);
  });
});
