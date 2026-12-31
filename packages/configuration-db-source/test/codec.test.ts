/* eslint-disable @typescript-eslint/no-unsafe-assignment */
/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable prettier/prettier */
import * as chai from 'chai';
import { DateTime, Settings, type Zone } from 'luxon';

import { DbConfigValueConverter, isConfigValueEqual } from './../src/index.js';

const expect = chai.expect;

const converter = new DbConfigValueConverter();
const OPTS = { TypeColumn: 'Type' };

// read a stored text value of a given Type back into its runtime value
function fromDb(value: any, type: string) {
  return converter.fromDB(value, { Type: type }, OPTS);
}

// serialize a runtime value of a given Type into its stored text form
function toDb(value: any, type: string) {
  return converter.toDB(value, { Type: type } as any, undefined as any, OPTS);
}

describe('DbConfigValueConverter', function () {
  describe('fromDB', () => {
    it('reads string-ish types as-is', () => {
      expect(fromDb('hello', 'string')).to.equal('hello');
      expect(fromDb('/path/to/file', 'file')).to.equal('/path/to/file');
      expect(fromDb('one', 'oneOf')).to.equal('one');
    });

    it('reads numeric types', () => {
      expect(fromDb('42', 'number')).to.equal(42);
      expect(fromDb('10.4', 'float')).to.equal(10.4);
      expect(fromDb('3', 'range')).to.equal(3);
    });

    it('reads canonical booleans', () => {
      expect(fromDb('true', 'boolean')).to.equal(true);
      expect(fromDb('false', 'boolean')).to.equal(false);
    });

    it('reads json / manyOf via JSON', () => {
      expect(fromDb(JSON.stringify({ a: 1 }), 'json')).to.deep.equal({ a: 1 });
      expect(fromDb('["a","b"]', 'manyOf')).to.deep.equal(['a', 'b']);
    });

    it('reads date / time / datetime (ISO) to luxon DateTime', () => {
      const d = fromDb('2026-06-24', 'date') as DateTime;
      expect(DateTime.isDateTime(d)).to.be.true;
      expect(d.day).to.equal(24);
      expect(d.month).to.equal(6);
      expect(d.year).to.equal(2026);

      const t = fromDb('13:05:09', 'time') as DateTime;
      expect(DateTime.isDateTime(t)).to.be.true;
      expect(t.hour).to.equal(13);
      expect(t.minute).to.equal(5);

      const dt = fromDb('2026-06-24T13:05:09.000', 'datetime') as DateTime;
      expect(DateTime.isDateTime(dt)).to.be.true;
    });

    it('reads range types into arrays of DateTime', () => {
      const dates = fromDb('2026-06-24;2026-06-25', 'date-range') as DateTime[];
      expect(dates).to.have.lengthOf(2);
      expect(dates.every((x) => DateTime.isDateTime(x))).to.be.true;
      expect(dates[1].day).to.equal(25);
    });

    it('passes null / empty values through untouched', () => {
      expect(fromDb(null, 'datetime')).to.equal(null);
      expect(fromDb(undefined, 'date')).to.equal(undefined);
      expect(fromDb('', 'json')).to.equal('');
    });
  });

  describe('toDB round-trips', () => {
    it('numbers / booleans / strings', () => {
      expect(toDb(42, 'number')).to.equal('42');
      expect(toDb(10.4, 'float')).to.equal('10.4');
      expect(toDb(true, 'boolean')).to.equal('true');
      expect(toDb(false, 'boolean')).to.equal('false');
      expect(toDb('hi', 'string')).to.equal('hi');
    });

    it('json / manyOf', () => {
      expect(toDb({ a: 1 }, 'json')).to.equal('{"a":1}');
      expect(toDb(['a', 'b'], 'manyOf')).to.equal('["a","b"]');
    });

    it('date / time / datetime serialize to ISO and round-trip', () => {
      const date = DateTime.fromISO('2026-06-24');
      const stored = toDb(date, 'date') as string;
      expect(stored).to.equal('2026-06-24');
      expect((fromDb(stored, 'date') as DateTime).day).to.equal(24);

      const dt = DateTime.fromISO('2026-06-24T13:05:09.000Z');
      const storedDt = toDb(dt, 'datetime') as string;
      expect(DateTime.isDateTime(fromDb(storedDt, 'datetime'))).to.be.true;
    });

    it('date-range round-trips', () => {
      const range = [DateTime.fromISO('2026-06-24'), DateTime.fromISO('2026-06-25')];
      const stored = toDb(range, 'date-range') as string;
      expect(stored).to.equal('2026-06-24;2026-06-25');
      const back = fromDb(stored, 'date-range') as DateTime[];
      expect(back.map((x) => x.day)).to.deep.equal([24, 25]);
    });

    it('serializes objects, arrays and dates without a model', () => {
      const noModel = (value: any) => converter.toDB(value, undefined as any, undefined as any, OPTS);

      expect(noModel({ a: 1 })).to.equal('{"a":1}');
      expect(noModel(['a', 'b'])).to.equal('["a","b"]');
      expect(noModel(DateTime.fromISO('2026-06-24T13:05:09.000Z').toUTC())).to.equal('2026-06-24T13:05:09.000Z');
      expect(noModel([DateTime.fromISO('2026-06-24T00:00:00.000Z').toUTC(), DateTime.fromISO('2026-06-25T00:00:00.000Z').toUTC()])).to.equal('2026-06-24T00:00:00.000Z;2026-06-25T00:00:00.000Z');
    });

    it('passes null / undefined through untouched', () => {
      expect(toDb(null, 'datetime')).to.equal(null);
      expect(toDb(undefined, 'number')).to.equal(undefined);
    });
  });

  describe('datetime and datetime-range are UTC instants', () => {
    let zone: Zone;

    before(() => {
      // Not UTC, so a reader or writer that takes the process zone fails here on any machine.
      zone = Settings.defaultZone;
      Settings.defaultZone = 'Europe/Warsaw';
    });

    after(() => {
      Settings.defaultZone = zone;
    });

    it('writes and reads text without an offset as the same UTC instant', () => {
      const text = '2026-06-24T13:05:09.000';

      expect(toDb(text, 'datetime')).to.equal('2026-06-24T13:05:09.000Z');
      expect((fromDb(text, 'datetime') as DateTime).toISO()).to.equal('2026-06-24T13:05:09.000Z');
    });

    it('writes a DateTime in another zone as UTC text that reads back unchanged', () => {
      const value = DateTime.fromISO('2026-06-24T13:05:09.000Z').setZone('Asia/Tokyo');

      const stored = toDb(value, 'datetime') as string;
      const back = fromDb(stored, 'datetime') as DateTime;

      expect(stored).to.equal('2026-06-24T13:05:09.000Z');
      expect(back.zoneName).to.equal('UTC');
      expect(toDb(back, 'datetime')).to.equal(stored);
    });

    it('writes and reads datetime-range ends by the same rules', () => {
      const stored = toDb(['2026-06-24T13:05:09.000', DateTime.fromISO('2026-06-25T13:05:09.000Z').setZone('Asia/Tokyo')], 'datetime-range') as string;
      const back = fromDb(stored, 'datetime-range') as DateTime[];

      expect(stored).to.equal('2026-06-24T13:05:09.000Z;2026-06-25T13:05:09.000Z');
      expect(back.map((x) => x.zoneName)).to.deep.equal(['UTC', 'UTC']);
      expect(toDb(back, 'datetime-range')).to.equal(stored);
      expect((fromDb('2026-06-24T13:05:09.000;2026-06-25T13:05:09.000', 'datetime-range') as DateTime[]).map((x) => x.toISO())).to.deep.equal([
        '2026-06-24T13:05:09.000Z',
        '2026-06-25T13:05:09.000Z',
      ]);
    });

    it('refuses an invalid DateTime instead of storing NULL', () => {
      expect(() => {
        toDb(DateTime.invalid('test'), 'datetime');
      }).to.throw(/not a valid instant/);
      expect(() => {
        toDb([DateTime.invalid('test')], 'datetime-range');
      }).to.throw(/not a valid instant/);
    });

    it('refuses text that is no datetime', () => {
      expect(() => {
        toDb('nope', 'datetime');
      }).to.throw('parameter: "nope" is not an ISO 8601 or SQL datetime');
    });

    it('reads an empty datetime-range end as null', () => {
      const [start, end] = fromDb('2026-06-24T13:05:09Z;', 'datetime-range') as (DateTime | null)[];

      expect(start?.toISO()).to.equal('2026-06-24T13:05:09.000Z');
      expect(end).to.equal(null);
    });
  });

  describe('date and time types are wall-clock values', () => {
    let zone: Zone;

    before(() => {
      zone = Settings.defaultZone;
      Settings.defaultZone = 'Europe/Warsaw';
    });

    after(() => {
      Settings.defaultZone = zone;
    });

    it('stores the written time of text with an offset', () => {
      expect(toDb('10:00:00Z', 'time')).to.equal('10:00:00.000');
      expect(toDb('10:00:00-05:00', 'time')).to.equal('10:00:00.000');
      expect(toDb(['08:00:00Z', '16:30:00+09:00'], 'time-range')).to.equal('08:00:00.000;16:30:00.000');
    });

    it('stores the local day of a date text with an offset', () => {
      expect(toDb('2026-01-01T23:00:00.000Z', 'date')).to.equal('2026-01-02');
      expect(toDb(['2026-01-01T23:00:00.000Z', '2026-01-04'], 'date-range')).to.equal('2026-01-02;2026-01-04');
    });

    it('stores a time without an offset as written on a day whose clock skips it', () => {
      const now = Settings.now;
      Settings.now = () => Date.UTC(2026, 2, 29, 12);
      try {
        expect(toDb('02:30:00', 'time')).to.equal('02:30:00.000');
        expect(toDb(['02:30:00', '03:30:00'], 'time-range')).to.equal('02:30:00.000;03:30:00.000');
      } finally {
        Settings.now = now;
      }
    });

    it('reads the ends of a range in the local zone', () => {
      const ends = fromDb('10:00:00.000;16:30:00.000', 'time-range') as DateTime[];
      expect(ends.map((x) => [x.hour, x.zoneName])).to.deep.equal([[10, 'Europe/Warsaw'], [16, 'Europe/Warsaw']]);
    });
  });

  describe('isConfigValueEqual', () => {
    it('treats equal DateTimes (different instances) as equal', () => {
      const a = DateTime.fromISO('2026-06-24T10:00:00.000Z');
      const b = DateTime.fromISO('2026-06-24T10:00:00.000Z');

      expect(a === b).to.be.false; // different instances
      expect(isConfigValueEqual(a, b)).to.be.true;
    });

    it('treats different DateTimes as not equal', () => {
      const a = DateTime.fromISO('2026-06-24T10:00:00.000Z');
      const b = DateTime.fromISO('2026-06-24T11:00:00.000Z');

      expect(isConfigValueEqual(a, b)).to.be.false;
    });

    it('compares arrays of DateTime element-wise', () => {
      const a = [DateTime.fromISO('2026-06-24T10:00:00.000Z'), DateTime.fromISO('2026-06-25T10:00:00.000Z')];
      const b = [DateTime.fromISO('2026-06-24T10:00:00.000Z'), DateTime.fromISO('2026-06-25T10:00:00.000Z')];
      const c = [DateTime.fromISO('2026-06-24T10:00:00.000Z'), DateTime.fromISO('2026-06-26T10:00:00.000Z')];

      expect(isConfigValueEqual(a, b)).to.be.true;
      expect(isConfigValueEqual(a, c)).to.be.false;
    });

    it('falls back to deep equality for non-DateTime values', () => {
      expect(isConfigValueEqual('a', 'a')).to.be.true;
      expect(isConfigValueEqual(1, 1)).to.be.true;
      expect(isConfigValueEqual({ a: 1 }, { a: 1 })).to.be.true;
      expect(isConfigValueEqual({ a: 1 }, { a: 2 })).to.be.false;
    });
  });
});
