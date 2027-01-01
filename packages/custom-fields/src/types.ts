import { toInstant } from '@spinajs/orm';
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
  /** JSON schema of one value a condition compares with. It knows no limits: `gt 0` is a question also when `min` is 1. */
  operand(options: ICustomFieldOptions): Record<string, unknown>;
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

/** A value as a client sends and reads it. An invalid DateTime becomes a text that no date schema takes. */
export function clientForm(type: CustomFieldType | undefined, value: unknown): unknown {
  if (!DateTime.isDateTime(value)) return value;
  return (type === 'date' ? value.toISODate() : value.toUTC().toISO()) ?? value.toString();
}

function utcDate(value: unknown): string | null {
  return DateTime.isDateTime(value) ? value.toISODate() : DateTime.fromISO(String(value), { zone: 'utc' }).toISODate();
}

const choiceSchema = (options: ICustomFieldOptions): Record<string, unknown> => ({ type: 'string', enum: choiceValues(options) });
const dateSchema = (): Record<string, unknown> => schemaOf('string', { format: 'date' });
const datetimeSchema = (): Record<string, unknown> => schemaOf('string', { format: 'date-time' });
const booleanSchema = (): Record<string, unknown> => schemaOf('boolean');

const TEXT = { stored: 'string', numeric: false, operand: () => schemaOf('string'), toStored: same, fromStored: same, compared: String } as const;
const NUMBER = {
  numeric: true,
  sortable: true,
  searchable: false,
  operators: ['eq', 'neq', ...RANGE, 'in', 'nin', ...NULLS],
  operand: () => schemaOf('number'),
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
    schema: booleanSchema,
    operand: booleanSchema,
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
    schema: dateSchema,
    operand: dateSchema,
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
    schema: datetimeSchema,
    operand: datetimeSchema,
    toStored: (v) => toInstant(v),
    fromStored: same,
    compared: (v) => toInstant(v)?.toISO() ?? null,
  },
  enum: {
    ...TEXT,
    sortable: true,
    searchable: false,
    operators: ['eq', 'neq', 'in', 'nin', ...NULLS],
    schema: choiceSchema,
    operand: choiceSchema,
  },
  'multi-enum': {
    stored: 'string',
    numeric: false,
    sortable: false,
    searchable: false,
    operators: ['in-set', 'nin-set', ...NULLS],
    schema: (o) => ({ type: 'array', uniqueItems: true, items: choiceSchema(o) }),
    operand: choiceSchema,
    toStored: (v) => (Array.isArray(v) ? [...new Set(v.map(String))].sort().join(SET_DELIMITER) : v),
    fromStored: (v) => (typeof v === 'string' && v !== '' ? v.split(SET_DELIMITER) : []),
    compared: same,
  },
});
