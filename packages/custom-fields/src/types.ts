import type { MetadataModel } from '@spinajs/orm';
import { DateTime } from 'luxon';

export const CUSTOM_FIELD_TYPES = ['string', 'text', 'number', 'integer', 'boolean', 'date', 'datetime', 'enum', 'multi-enum'] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

export type CustomFieldOperator = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'between' | 'notbetween' | 'in' | 'nin' | 'like' | 'b-like' | 'e-like' | 'nlike' | 'in-set' | 'nin-set' | 'isnull' | 'notnull';

export interface ICustomFieldChoice {
  value: string;
  /** Language code to text. */
  labels: Record<string, string>;
}

export interface ICustomFieldOptions {
  /** The allowed values of an enum or multi-enum field. */
  choices?: ICustomFieldChoice[];
  minLength?: number;
  /** Default 255 for a string field, no limit for a text field. */
  maxLength?: number;
  min?: number;
  max?: number;
}

export interface IFieldType {
  /** The metadata row `Type`; only values every existing metadata table accepts. */
  readonly stored: MetadataModel<unknown>['Type'];
  /** The stored text is compared and sorted as a number. */
  readonly numeric: boolean;
  readonly sortable: boolean;
  /** A definition of this type may be Searchable: a list's `search` text matches its value. */
  readonly searchable: boolean;
  readonly operators: readonly CustomFieldOperator[];
  /** JSON schema of one value as a client sends it. */
  schema(options: ICustomFieldOptions): Record<string, unknown>;
  /** A validated input value as it is assigned to the metadata row. */
  toStored(value: unknown): unknown;
  /** What the metadata row holds, as the application reads it. */
  fromStored(value: unknown): unknown;
  /** The value a condition binds against the stored text. */
  compared(value: unknown): unknown;
}

export const CUSTOM_FIELD_KEY = /^[a-z][a-z0-9_]{0,62}$/;
// Lower case only: LIKE is case-insensitive on SQLite and MySQL's default collation, so 'A' and 'a' would match each other.
export const CHOICE_VALUE = /^[a-z0-9_-]{1,64}$/;
/** Joins the choices of a multi-enum value; `CHOICE_VALUE` excludes it. */
export const SET_DELIMITER = ',';
export const STORAGE_PREFIX = 'cf:';

/** The metadata `Key` that holds the custom field `key`. */
export function storageKey(key: string): string {
  return `${STORAGE_PREFIX}${key}`;
}

const NULLS = ['isnull', 'notnull'] as const;
const RANGE = ['gt', 'gte', 'lt', 'lte', 'between', 'notbetween'] as const;
const LIKE = ['like', 'b-like', 'e-like', 'nlike'] as const;

const same = (value: unknown): unknown => value;
const choiceValues = (options: ICustomFieldOptions): string[] => (options.choices ?? []).map((c) => c.value);

function schemaOf(type: string, keywords: Record<string, number | string | undefined> = {}): Record<string, unknown> {
  return Object.fromEntries(Object.entries({ type, ...keywords }).filter(([, v]) => v !== undefined));
}

function utcDate(value: unknown): string | null {
  return DateTime.isDateTime(value) ? value.toISODate() : DateTime.fromISO(String(value), { zone: 'utc' }).toISODate();
}

function utcInstant(value: unknown): DateTime {
  return (DateTime.isDateTime(value) ? value : DateTime.fromISO(String(value))).toUTC();
}

const TEXT = { stored: 'string', numeric: false, toStored: same, fromStored: same, compared: String } as const;
const NUMBER = {
  numeric: true,
  sortable: true,
  searchable: false,
  operators: ['eq', 'neq', ...RANGE, 'in', 'nin', ...NULLS],
  toStored: same,
  fromStored: Number,
  compared: Number,
} as const;

export const FIELD_TYPES: Readonly<Record<CustomFieldType, IFieldType>> = Object.freeze({
  string: {
    ...TEXT,
    sortable: true,
    searchable: true,
    operators: ['eq', 'neq', 'in', 'nin', ...LIKE, ...NULLS],
    schema: (o) => schemaOf('string', { minLength: o.minLength, maxLength: o.maxLength ?? 255 }),
  },
  text: {
    ...TEXT,
    sortable: false,
    searchable: true,
    operators: [...LIKE, ...NULLS],
    schema: (o) => schemaOf('string', { minLength: o.minLength, maxLength: o.maxLength }),
  },
  number: { ...NUMBER, stored: 'float', schema: (o) => schemaOf('number', { minimum: o.min, maximum: o.max }) },
  integer: { ...NUMBER, stored: 'number', schema: (o) => schemaOf('integer', { minimum: o.min, maximum: o.max }) },
  boolean: {
    stored: 'boolean',
    numeric: false,
    sortable: true,
    searchable: false,
    operators: ['eq', 'neq', ...NULLS],
    schema: () => schemaOf('boolean'),
    toStored: same,
    fromStored: same,
    compared: (v) => (v ? 'true' : 'false'),
  },
  date: {
    stored: 'string',
    numeric: false,
    sortable: true,
    searchable: false,
    operators: ['eq', 'neq', ...RANGE, ...NULLS],
    schema: () => schemaOf('string', { format: 'date' }),
    toStored: utcDate,
    fromStored: (v) => DateTime.fromISO(String(v), { zone: 'utc' }),
    compared: utcDate,
  },
  datetime: {
    stored: 'datetime',
    numeric: false,
    sortable: true,
    searchable: false,
    operators: ['eq', 'neq', ...RANGE, ...NULLS],
    schema: () => schemaOf('string', { format: 'date-time' }),
    toStored: utcInstant,
    fromStored: same,
    compared: (v) => utcInstant(v).toISO(),
  },
  enum: {
    ...TEXT,
    sortable: true,
    searchable: false,
    operators: ['eq', 'neq', 'in', 'nin', ...NULLS],
    schema: (o) => ({ type: 'string', enum: choiceValues(o) }),
  },
  'multi-enum': {
    stored: 'string',
    numeric: false,
    sortable: false,
    searchable: false,
    operators: ['in-set', 'nin-set', ...NULLS],
    schema: (o) => ({ type: 'array', uniqueItems: true, items: { type: 'string', enum: choiceValues(o) } }),
    toStored: (v) => (Array.isArray(v) ? [...new Set(v.map(String))].sort().join(SET_DELIMITER) : v),
    fromStored: (v) => (typeof v === 'string' && v !== '' ? v.split(SET_DELIMITER) : []),
    compared: same,
  },
});
