import { expect } from 'chai';
import { DateTime } from 'luxon';
import * as dateHelpers from '../../src/helpers/date.js';

describe('Date Helpers', () => {
  const testDate = '2025-12-29T10:30:00.000Z';
  const testDate2 = '2025-12-31T10:30:00.000Z';

  describe('Format Date', () => {
    it('should format date from ISO string', () => {
      const result = dateHelpers.formatDate(testDate, 'dd/MM/yyyy');
      expect(result).to.match(/29\/12\/2025/);
    });

    it('should format Date object', () => {
      const date = new Date(testDate);
      const result = dateHelpers.formatDate(date, 'yyyy-MM-dd');
      expect(result).to.match(/2025-12-29/);
    });

    it('should format DateTime object', () => {
      const dt = DateTime.fromISO(testDate);
      const result = dateHelpers.formatDate(dt, 'yyyy-MM-dd');
      expect(result).to.match(/2025-12-29/);
    });

    it('should return empty string for invalid input', () => {
      expect(dateHelpers.formatDate(null, 'yyyy-MM-dd')).to.equal('');
    });
  });

  describe('Current Time', () => {
    it('should get current time', () => {
      const result = dateHelpers.now();
      expect(result).to.be.a('string');
      expect(result).to.include('T');
    });

    it('should format current time', () => {
      const result = dateHelpers.now('yyyy-MM-dd');
      expect(result).to.match(/\d{4}-\d{2}-\d{2}/);
    });
  });

  describe('Relative Dates', () => {
    it('should get relative time', () => {
      const result = dateHelpers.dateRelative(testDate);
      expect(result).to.be.a('string');
    });
  });

  describe('Date Arithmetic', () => {
    it('should add days to date', () => {
      const result = dateHelpers.dateAdd(testDate, 5, 'days');
      expect(result).to.include('2026-01-03');
    });

    it('should subtract days from date', () => {
      const result = dateHelpers.dateSubtract(testDate, 5, 'days');
      expect(result).to.include('2025-12-24');
    });

    it('should calculate difference in days', () => {
      const result = dateHelpers.dateDiff(testDate, testDate2, 'days');
      expect(result).to.equal(2);
    });
  });

  describe('Date Comparisons', () => {
    it('should check if date is before another', () => {
      expect(dateHelpers.dateBefore(testDate, testDate2)).to.be.true;
      expect(dateHelpers.dateBefore(testDate2, testDate)).to.be.false;
    });

    it('should check if date is after another', () => {
      expect(dateHelpers.dateAfter(testDate2, testDate)).to.be.true;
      expect(dateHelpers.dateAfter(testDate, testDate2)).to.be.false;
    });

    it('should compare times on the same day', () => {
      const morning = '2025-12-29T10:00:00.000Z';
      const noon = '2025-12-29T12:00:00.000Z';
      expect(dateHelpers.dateBefore(morning, noon)).to.be.true;
      expect(dateHelpers.dateAfter(morning, noon)).to.be.false;
      expect(dateHelpers.dateAfter(noon, morning)).to.be.true;
    });

    it('should check if date is between two dates', () => {
      const midDate = '2025-12-30T10:30:00.000Z';
      expect(dateHelpers.dateBetween(midDate, testDate, testDate2)).to.be.true;
      expect(dateHelpers.dateBetween(testDate, midDate, testDate2)).to.be.false;
    });
  });

  describe('Period Boundaries', () => {
    it('should get start of day', () => {
      const result = dateHelpers.dateStartOf(testDate, 'day');
      expect(result).to.include('T00:00:00');
    });

    it('should get end of day', () => {
      const result = dateHelpers.dateEndOf(testDate, 'day');
      expect(result).to.include('T23:59:59');
    });

    it('should get start of month', () => {
      const result = dateHelpers.dateStartOf(testDate, 'month');
      expect(result).to.include('2025-12-01');
    });
  });

  it('should take a unit in singular and plural, and a day for an unknown one', () => {
    for (const unit of ['year', 'month', 'week', 'day', 'hour', 'minute', 'second']) {
      const plural = `${unit}s`;
      expect(dateHelpers.dateAdd(testDate, 2, plural)).to.equal(dateHelpers.dateAdd(testDate, 2, unit));
      expect(dateHelpers.dateDiff(testDate, testDate2, plural)).to.equal(dateHelpers.dateDiff(testDate, testDate2, unit));
      expect(dateHelpers.dateStartOf(testDate, plural)).to.equal(dateHelpers.dateStartOf(testDate, unit));
      expect(dateHelpers.dateEndOf(testDate, plural)).to.equal(dateHelpers.dateEndOf(testDate, unit));
    }
    expect(dateHelpers.dateAdd(testDate, 2, 'fortnight')).to.equal(dateHelpers.dateAdd(testDate, 2, 'day'));
  });

  it('should print nothing for an invalid Date and an unparsable string as it is', () => {
    const invalid = new Date('nonsense');
    expect(dateHelpers.formatDate(invalid, 'yyyy')).to.equal('');
    expect(dateHelpers.dateISO(invalid)).to.equal('');
    expect(dateHelpers.timestamp(invalid)).to.equal(0);
    expect(dateHelpers.formatDate('nonsense', 'yyyy')).to.equal('nonsense');
    expect(dateHelpers.dateISO('nonsense')).to.equal('nonsense');
  });

  describe('Conversions', () => {
    it('should convert to ISO', () => {
      const result = dateHelpers.dateISO(new Date(testDate));
      expect(result).to.be.a('string');
      expect(result).to.include('T');
    });

    it('should get timestamp', () => {
      const result = dateHelpers.timestamp(testDate);
      expect(result).to.be.a('number');
      expect(result).to.be.greaterThan(0);
    });

    it('should get unix timestamp', () => {
      const result = dateHelpers.unixTimestamp(testDate);
      expect(result).to.be.a('number');
      expect(result).to.be.greaterThan(0);
    });

    it('should parse from timestamp', () => {
      const dt = DateTime.fromISO(testDate);
      const ts = dt.toMillis();
      const result = dateHelpers.fromTimestamp(ts);
      expect(result).to.be.a('string');
      expect(result).to.include('2025');
      expect(result).to.include('12-29');
    });
  });

  describe('Date Parts', () => {
    it('should get year', () => {
      expect(dateHelpers.year(testDate)).to.equal(2025);
    });

    it('should get month', () => {
      expect(dateHelpers.month(testDate)).to.equal(12);
    });

    it('should get day', () => {
      expect(dateHelpers.day(testDate)).to.equal(29);
    });

    it('should get hour', () => {
      const result = dateHelpers.hour(testDate);
      expect(result).to.be.a('number');
      expect(result).to.be.at.least(0);
      expect(result).to.be.at.most(23);
    });

    it('should get minute', () => {
      const result = dateHelpers.minute(testDate);
      expect(result).to.be.a('number');
      expect(result).to.be.at.least(0);
      expect(result).to.be.at.most(59);
    });

    it('should get weekday', () => {
      const result = dateHelpers.weekday(testDate);
      expect(result).to.be.a('number');
      expect(result).to.be.at.least(1);
      expect(result).to.be.at.most(7);
    });
  });

  // Handlebars appends its options object as the last arg; helpers with a trailing
  // optional-default param must fall back to the default instead of using that object.
  describe('Handlebars options-arg guards', () => {
    const OPT: any = { hash: {}, data: { root: {} }, loc: {}, name: 'helper' };

    it('now returns a non-empty ISO string when called with only the options object', () => {
      const result = dateHelpers.now(OPT);
      expect(result).to.be.a('string');
      expect(result.length).to.be.greaterThan(0);
      expect(DateTime.fromISO(result).isValid).to.equal(true);
    });

    it('timestamp returns current millis when called with only the options object', () => {
      const result = dateHelpers.timestamp(OPT);
      expect(result).to.be.a('number');
      expect(result).to.be.greaterThan(0);
    });

    it('unixTimestamp returns current seconds when called with only the options object', () => {
      const result = dateHelpers.unixTimestamp(OPT);
      expect(result).to.be.a('number');
      expect(result).to.be.greaterThan(0);
    });

    it('dateAdd and dateStartOf default the unit when unit arg is the options object', () => {
      expect(dateHelpers.dateAdd(testDate, 2, OPT)).to.include('2025-12-31');
      expect(dateHelpers.dateStartOf(testDate, OPT)).to.equal(dateHelpers.dateStartOf(testDate, 'day'));
    });

    it('dateDiff uses default unit (days) when unit arg is the options object', () => {
      const result = dateHelpers.dateDiff('2020-01-01', '2020-01-10', OPT);
      expect(result).to.equal(9);
    });
  });
});
