import { expect } from 'chai';
import 'mocha';
import { InvalidArgument } from '@spinajs/exceptions';
import { DateTime } from 'luxon';
import { IColumnDescriptor } from '@spinajs/orm';

import { IsoDatetimeValueConverter, SqlDatetimeValueConverter } from '../src/converters.js';

const AT = Date.UTC(2026, 9, 19, 12, 0, 0, 123);
// A fifth argument means dehydrating, so a statement value is written with four.
const write = (c: SqlDatetimeValueConverter, value: unknown, column?: object, dehydrate?: object) => (dehydrate ? c.toDB(value, null as any, column as any, undefined, dehydrate) : c.toDB(value, null as any, column as any));

describe('SqlDatetimeValueConverter (MySQL)', () => {
  const c = new SqlDatetimeValueConverter();

  it('writes the UTC wall clock with milliseconds, whatever the zone of the input', () => {
    expect(write(c, new Date(AT))).to.eq('2026-10-19 12:00:00.123');
    expect(write(c, DateTime.fromMillis(AT).setZone('Asia/Kolkata'))).to.eq('2026-10-19 12:00:00.123');
    expect(write(c, '2026-10-19T14:00:00.123+02:00')).to.eq('2026-10-19 12:00:00.123');
  });

  it('keeps both instants of a DST fold apart', () => {
    const first = DateTime.fromMillis(Date.UTC(2026, 9, 25, 0, 30)).setZone('Europe/Warsaw');
    const second = DateTime.fromMillis(Date.UTC(2026, 9, 25, 1, 30)).setZone('Europe/Warsaw');

    expect(first.toFormat('HH:mm'), 'the same local wall clock').to.eq(second.toFormat('HH:mm'));
    expect(write(c, first)).to.eq('2026-10-25 00:30:00.000');
    expect(write(c, second)).to.eq('2026-10-25 01:30:00.000');
  });

  it('writes four-digit years to the millisecond', () => {
    expect(write(c, DateTime.utc(9999, 12, 31, 23, 59, 59, 999))).to.eq('9999-12-31 23:59:59.999');
  });

  it('writes unix seconds into a numeric column', () => {
    expect(write(c, new Date(AT), { Name: 'at', Type: 'int' })).to.eq(Math.floor(AT / 1000));
  });

  it('dehydrates in UTC', () => {
    expect(write(c, new Date(AT), undefined, { dateTimeFormat: 'iso' })).to.eq('2026-10-19T12:00:00.123Z');
    expect(write(c, new Date(AT), undefined, { dateTimeFormat: 'sql' })).to.eq('2026-10-19 12:00:00.123');
    expect(write(c, new Date(AT), undefined, { dateTimeFormat: 'unix' })).to.eq(Math.floor(AT / 1000));
  });

  it('dehydrates as ISO 8601 in UTC when no format is asked for, as toJSON() does', () => {
    expect(c.toDB(new Date(AT), null as any, { Name: 'at', Type: 'datetime' } as any, undefined, undefined)).to.eq('2026-10-19T12:00:00.123Z');
    expect(write(c, DateTime.fromMillis(AT).setZone('Asia/Kolkata'), undefined, {})).to.eq('2026-10-19T12:00:00.123Z');
  });

  it('writes null for no value and refuses text that is not a datetime', () => {
    expect(write(c, null)).to.eq(null);
    expect(write(c, undefined)).to.eq(null);
    expect(() => write(c, 'soon', { Name: 'at', Type: 'datetime' })).to.throw(InvalidArgument, 'column at');
  });

  it('reads a driver value as a DateTime in UTC', () => {
    const dt = c.fromDB(new Date(AT))!;

    expect(dt.toMillis()).to.eq(AT);
    expect(dt.zoneName).to.eq('UTC');
  });
});

describe('IsoDatetimeValueConverter (PostgreSQL, SQLite, MSSQL)', () => {
  const c = new IsoDatetimeValueConverter();

  it('writes fixed-width ISO-8601 in UTC, so text order is time order', () => {
    const texts = [Date.UTC(2026, 0, 1), Date.UTC(2026, 0, 1, 0, 0, 0, 1), Date.UTC(2026, 9, 25, 0, 30), AT].map((ms) => write(c, DateTime.fromMillis(ms).setZone('Asia/Kolkata')) as string);

    expect(texts[3]).to.eq('2026-10-19T12:00:00.123Z');
    expect(texts.every((t) => t.length === 24)).to.eq(true);
    expect([...texts].sort()).to.deep.eq([texts[0], texts[1], texts[3], texts[2]]);
  });

  it('reads its own text back', () => {
    expect(c.fromDB('2026-10-19T12:00:00.123Z')!.toMillis()).to.eq(AT);
  });
});

describe('datetime converters on a DATE column', () => {
  const column = { Name: 'Day', Type: 'date' } as IColumnDescriptor;
  const early = DateTime.fromISO('2026-06-01T00:30:00+14:00', { setZone: true });

  for (const c of [new SqlDatetimeValueConverter(), new IsoDatetimeValueConverter()]) {
    it(`${c.constructor.name}: writes the calendar day of the value in its own zone`, () => {
      expect(c.toDB(early, undefined, column)).to.eq('2026-06-01');
      expect(c.toDB(new Date(2026, 5, 1, 0, 30), undefined, column)).to.eq('2026-06-01');
      expect(c.toDB('2026-06-01', undefined, column)).to.eq('2026-06-01');
      expect(c.toDB(null, undefined, column)).to.eq(null);
    });

    it(`${c.constructor.name}: keeps the day of a value read back and saved again`, () => {
      expect(c.toDB(c.fromDB(new Date('2026-06-01T00:00:00Z')), undefined, column)).to.eq('2026-06-01');
      expect(c.toDB(c.fromDB('2026-06-01'), undefined, column)).to.eq('2026-06-01');
    });

    it(`${c.constructor.name}: keeps a DateTime the app assigned as it is, zone included`, () => {
      expect(c.fromDB(early)!.toISO()).to.eq(early.toISO());
    });

    it(`${c.constructor.name}: dehydrates a DATE column as an instant and refuses text that is not a date`, () => {
      expect(c.toDB(early, undefined, column, undefined, {})).to.eq('2026-05-31T10:30:00.000Z');
      expect(() => c.toDB('soon', undefined, column)).to.throw(InvalidArgument, 'column Day');
    });
  }
});

describe('datetime converters on a numeric column', () => {
  const at = DateTime.fromMillis(1794612404654, { zone: 'utc' });
  const column = (Type: string) => ({ Name: 'At', Type }) as IColumnDescriptor;
  const c = new IsoDatetimeValueConverter();

  it('reads a number as seconds without the option', () => {
    expect(c.fromDB(1794612404)!.toMillis()).to.equal(1794612404000);
    expect(c.toDB(1794612404, undefined, column('integer'))).to.equal(1794612404);
  });

  it('keeps milliseconds when the column asks for them', () => {
    const options = { unit: 'milliseconds' as const };
    const written = c.toDB(at, undefined, column('integer'), options);
    expect(written).to.equal(1794612404654);
    expect(c.fromDB(written, undefined, options)!.toMillis()).to.equal(1794612404654);
    expect(new SqlDatetimeValueConverter().toDB(at, undefined, column('bigint'), options)).to.equal(1794612404654);
  });

  it('writes whole milliseconds for an instant with a fraction of a millisecond', () => {
    const options = { unit: 'milliseconds' as const };
    expect(c.toDB(DateTime.fromSeconds(1794612404.6547), undefined, column('integer'), options)).to.equal(1794612404654);
    expect(c.toDB(DateTime.fromMillis(1794612404654.7), undefined, column('bigint'), options)).to.equal(1794612404654);
    expect(c.toDB(1794612404654.7, undefined, column('integer'), options)).to.equal(1794612404654);
  });

  it('reads a number given to a milliseconds column as milliseconds', () => {
    expect(c.toDB(1794612404654, undefined, column('integer'), { unit: 'milliseconds' })).to.equal(1794612404654);
    expect(c.toDB(1794612404654, undefined, column('integer'), { unit: 'milliseconds' }, {})).to.equal('2026-11-13T23:26:44.654Z');
    expect(c.toDB(1794612404654, undefined, column('text'), { unit: 'milliseconds' })).to.equal('2026-11-13T23:26:44.654Z');
  });

  it('reads integer text, as pg int8 and MSSQL bigint arrive, in the declared unit', () => {
    expect(c.fromDB('1794612404654', undefined, { unit: 'milliseconds' })!.toMillis()).to.equal(1794612404654);
    expect(c.fromDB('1794612404')!.toMillis()).to.equal(1794612404000);
    expect(c.fromDB('1794612404.654')!.toMillis()).to.equal(1794612404654);
  });

  it('writes text to a text column and dehydrates as ISO 8601 under the milliseconds unit', () => {
    expect(c.toDB(at, undefined, column('text'), { unit: 'milliseconds' })).to.equal('2026-11-13T23:26:44.654Z');
    expect(c.toDB(at, undefined, column('integer'), { unit: 'milliseconds' }, {})).to.equal('2026-11-13T23:26:44.654Z');
  });
});

describe('an invalid instant (SqlDatetimeValueConverter for MySQL, IsoDatetimeValueConverter for MSSQL, SQLite and PostgreSQL)', () => {
  const NOT_AN_INSTANT: Array<[string, () => unknown]> = [
    ['DateTime.invalid', () => DateTime.invalid('test')],
    ['Invalid Date', () => new Date(NaN)],
    ['NaN', () => NaN],
    ['Infinity', () => Infinity],
    ['-Infinity', () => -Infinity],
  ];
  const expiresAt = (Type: string) => ({ Name: 'ExpiresAt', Type }) as IColumnDescriptor;

  for (const c of [new SqlDatetimeValueConverter(), new IsoDatetimeValueConverter()]) {
    for (const [label, make] of NOT_AN_INSTANT) {
      it(`${c.constructor.name}: ${label} throws naming the column, for a text and a numeric column, a statement and toJSON()`, () => {
        for (const column of [expiresAt('datetime'), expiresAt('bigint')]) {
          expect(() => c.toDB(make(), undefined, column, { unit: 'milliseconds' }), column.Type).to.throw(InvalidArgument, /^column ExpiresAt: .* is not a valid instant$/);
          expect(() => c.toDB(make(), undefined, column, { unit: 'seconds' }, {}), `${column.Type} dehydrated`).to.throw(InvalidArgument, /^column ExpiresAt: /);
        }
      });
    }

    it(`${c.constructor.name}: null, undefined and '' still write NULL`, () => {
      for (const value of [null, undefined, '']) {
        expect(c.toDB(value, undefined, expiresAt('datetime'), { unit: 'seconds' }), String(value)).to.eq(null);
      }
    });
  }
});

describe('a stored value that is no valid datetime', () => {
  const UNREADABLE: Array<[string, unknown]> = [
    ['text', 'not a date'],
    ['a month 13', '2026-13-01 00:00:00'],
    ['empty text', ''],
    ['an Invalid Date, a MySQL zero date', new Date(NaN)],
    ['Infinity', Infinity],
    ['-Infinity', -Infinity],
    ['an invalid DateTime', DateTime.invalid('test')],
  ];

  for (const c of [new SqlDatetimeValueConverter(), new IsoDatetimeValueConverter()]) {
    for (const [label, value] of UNREADABLE) {
      it(`${c.constructor.name}: ${label} reads as null, and as an invalid DateTime under unreadable: 'invalid'`, () => {
        for (const unit of ['seconds', 'milliseconds'] as const) {
          expect(c.fromDB(value, undefined, { unit })).to.eq(null);
          expect(c.fromDB(value, undefined, { unit, unreadable: 'null' })).to.eq(null);
          expect(c.fromDB(value, undefined, { unit, unreadable: 'invalid' })!.isValid).to.eq(false);
        }
      });
    }

    it(`${c.constructor.name}: NULL and a readable value read the same under unreadable: 'invalid'`, () => {
      expect(c.fromDB(null, undefined, { unreadable: 'invalid' })).to.eq(null);
      expect(c.fromDB(undefined, undefined, { unreadable: 'invalid' })).to.eq(null);
      expect(c.fromDB(new Date(AT), undefined, { unreadable: 'invalid' })!.toMillis()).to.eq(AT);
    });
  }
});
