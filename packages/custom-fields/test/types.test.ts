import 'mocha';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import { CHOICE_VALUE, CUSTOM_FIELD_KEY, FIELD_TYPES, storageKey } from '../src/types.js';

describe('field types', () => {
  it('stores each type in an existing metadata Type', () => {
    expect(Object.fromEntries(Object.entries(FIELD_TYPES).map(([k, t]) => [k, t.stored]))).to.deep.eq({
      string: 'string',
      text: 'string',
      number: 'float',
      integer: 'number',
      boolean: 'boolean',
      date: 'string',
      datetime: 'datetime',
      enum: 'string',
      'multi-enum': 'string',
    });
  });

  it('stores a date as an ISO date and reads it as a UTC DateTime', () => {
    expect(FIELD_TYPES.date.toStored('2026-12-19')).to.eq('2026-12-19');
    expect(FIELD_TYPES.date.toStored(DateTime.fromISO('2026-12-19T23:30:00+02:00', { setZone: true }))).to.eq('2026-12-19');
    const read = FIELD_TYPES.date.fromStored('2026-12-19');
    expect(DateTime.isDateTime(read) && read.toISO()).to.eq('2026-12-19T00:00:00.000Z');
  });

  it('compares a datetime as the canonical UTC text the converter stores', () => {
    expect(FIELD_TYPES.datetime.compared('2026-12-19T10:00:00+02:00')).to.eq('2026-12-19T08:00:00.000Z');
    expect(FIELD_TYPES.datetime.compared('2026-12-19T10:00:00')).to.eq('2026-12-19T10:00:00.000Z');
    expect(FIELD_TYPES.datetime.compared('2026-12-19 10:00:00Z')).to.eq('2026-12-19T10:00:00.000Z');
  });

  it('stores a multi-enum as sorted unique choices joined by the set delimiter', () => {
    expect(FIELD_TYPES['multi-enum'].toStored(['b', 'a', 'b'])).to.eq('a,b');
    expect(FIELD_TYPES['multi-enum'].fromStored('a,b')).to.deep.eq(['a', 'b']);
    expect(FIELD_TYPES['multi-enum'].fromStored('')).to.deep.eq([]);
  });

  it('builds the value schema from the options', () => {
    expect(FIELD_TYPES.string.schema({ minLength: 2 })).to.deep.eq({ type: 'string', minLength: 2, maxLength: 255 });
    expect(FIELD_TYPES.text.schema({})).to.deep.eq({ type: 'string' });
    expect(FIELD_TYPES.integer.schema({ min: 0, max: 5 })).to.deep.eq({ type: 'integer', minimum: 0, maximum: 5 });
    expect(FIELD_TYPES.enum.schema({ choices: [{ value: 'red', labels: { en: 'Red' } }] })).to.deep.eq({ type: 'string', enum: ['red'] });
  });

  it('lists the operators of each type', () => {
    expect(FIELD_TYPES.boolean.operators).to.deep.eq(['eq', 'neq', 'isnull', 'notnull']);
    expect(FIELD_TYPES['multi-enum'].operators).to.deep.eq(['in-set', 'nin-set', 'isnull', 'notnull']);
    expect(FIELD_TYPES.text.operators).to.deep.eq(['like', 'b-like', 'e-like', 'nlike', 'isnull', 'notnull']);
  });

  it('marks only text types searchable (matched by the list search text)', () => {
    const searchable = Object.entries(FIELD_TYPES).filter(([, t]) => t.searchable);
    expect(searchable.map(([k]) => k)).to.deep.eq(['string', 'text']);
  });

  it('accepts lower-case snake keys and lower-case choice values only', () => {
    expect(CUSTOM_FIELD_KEY.test('delivery_note')).to.eq(true);
    expect(['Delivery', 'a-b', 'a:b', '1a', 'a'.repeat(64)].some((k) => CUSTOM_FIELD_KEY.test(k))).to.eq(false);
    expect(['red', 'dark-blue', 'x_1'].every((v) => CHOICE_VALUE.test(v))).to.eq(true);
    expect(['Red', 'a,b'].some((v) => CHOICE_VALUE.test(v))).to.eq(false);
    expect(storageKey('color')).to.eq('cf:color');
  });
});
