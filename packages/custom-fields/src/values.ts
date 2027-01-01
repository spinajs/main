import { InvalidOperation } from '@spinajs/exceptions';
import { MetadataRelation } from '@spinajs/orm';
import type { MetadataModel, ModelBase } from '@spinajs/orm';
import { DateTime } from 'luxon';
import type { CustomFieldsSpec, MetadataRows } from './custom-field-models.js';
import type { CustomFieldDefinitionSet, CustomFieldsMode } from './definition-set.js';
import { CustomFieldDefinitions } from './definitions.js';
import type { CustomFieldDefinition } from './models/CustomFieldDefinition.js';
import { FIELD_TYPES, STORAGE_PREFIX, storageKey } from './types.js';
import type { CustomFieldType } from './types.js';

type ValueRelation = MetadataRelation<MetadataModel<unknown>, ModelBase>;

const isValueRelation = (relation: unknown): relation is ValueRelation => relation instanceof MetadataRelation;

/** A value as a client sends and reads it. An invalid DateTime becomes a text that no date schema takes. */
function clientForm(type: CustomFieldType | undefined, value: unknown): unknown {
  if (!DateTime.isDateTime(value)) return value;
  return (type === 'date' ? value.toISODate() : value.toUTC().toISO()) ?? value.toString();
}

/** The custom fields of one row, as `row.customFields()` answers them. */
export class CustomFieldValues {
  /** Values set and not saved, by field key; `null` removes the stored value. */
  public readonly Changes = new Map<string, unknown>();

  protected Definitions: CustomFieldDefinitionSet | undefined;

  /** By field key; undefined before `load()`. Not read from the relation, where a populate() drops unsaved entries. */
  protected Stored: Map<string, unknown> | undefined;

  constructor(
    protected readonly row: ModelBase,
    protected readonly spec: CustomFieldsSpec,
  ) {}

  /** Reads the definitions and the stored values. Unsaved changes stay. */
  public async load(): Promise<this> {
    this.Definitions = await (await this.service()).of(this.spec.entity);
    const owner: unknown = Reflect.get(this.row, this.spec.primaryKey);
    const stored = new Map<string, unknown>();
    if (owner !== undefined && owner !== null) {
      for (const row of await this.spec.metadata.query<MetadataRows>().where(this.spec.foreignKey, owner).whereStartsWith('Key', STORAGE_PREFIX)) {
        stored.set(row.Key.slice(STORAGE_PREFIX.length), row.Value);
      }
    }
    this.Stored = stored;
    return this;
  }

  /** The unsaved change as it was set, else the stored value, else the default. Needs `load()`. */
  public get(key: string): unknown {
    if (this.Definitions === undefined || this.Stored === undefined) {
      throw new InvalidOperation(`custom fields of ${this.spec.entity}: await load() before you read a value`);
    }
    const field = this.Definitions.get(key);
    if (field === undefined) return undefined;
    if (this.Changes.has(key)) return this.Changes.get(key);
    const type = FIELD_TYPES[field.Type];
    if (this.Stored.has(key)) return type.fromStored(this.Stored.get(key));
    return field.Default === null ? undefined : type.fromStored(type.toStored(field.Default));
  }

  /** The fields that have a value, in the form a client reads; undefined before `load()`. */
  public toObject(): Record<string, unknown> | undefined {
    if (this.Definitions === undefined || this.Stored === undefined) return undefined;
    const values = this.Definitions.fields.map((f): [string, unknown] => [f.Key, clientForm(f.Type, this.get(f.Key))]);
    return Object.fromEntries(values.filter(([, value]) => value !== undefined && value !== null));
  }

  /** Changes a value until `save()` stores it; `null` removes it, `undefined` changes nothing. */
  public set(key: string, value: unknown): this {
    if (value !== undefined) this.Changes.set(key, value);
    return this;
  }

  /** Stages the default of each field that has neither a stored value nor an unsaved change. Needs `load()`. */
  public applyDefaults(): this {
    for (const { Key, Default } of this.Definitions?.fields ?? []) {
      if (Default !== null && !this.Changes.has(Key) && this.Stored?.has(Key) === false) this.Changes.set(Key, Default);
    }
    return this;
  }

  public stage(values: Record<string, unknown>): this {
    for (const [key, value] of Object.entries(values)) this.set(key, value);
    return this;
  }

  /** @throws ValidationFailed when an unsaved change breaks its definition, or an insert lacks a required field */
  public async validate(mode: CustomFieldsMode): Promise<void> {
    const service = await this.service();
    const definitions = (this.Definitions ??= await service.of(this.spec.entity));
    const changes = Object.fromEntries([...this.Changes].map(([key, value]) => [key, clientForm(definitions.get(key)?.Type, value)]));
    // An upsert is an insert too: a required field it does not set can be stored already.
    service.validateValues(definitions, mode === 'insert' ? { ...this.toObject(), ...changes } : changes, mode);
  }

  /** Checks the unsaved changes and stores them. */
  public async save(): Promise<void> {
    if (this.Changes.size === 0) return;
    await this.validate('update');
    await this.persist();
  }

  /**
   * Stores the unsaved changes without a check, for a caller that ran `validate()`. They stay unsaved until the outermost
   * transaction commits, so a retry after a rollback stores them again.
   */
  public async persist(): Promise<void> {
    const fields = (this.Definitions?.fields ?? []).filter((f) => this.Changes.has(f.Key));
    if (fields.length === 0) return;
    const values = new Map(fields.map((f): [string, unknown] => [f.Key, this.Changes.get(f.Key)]));
    const list = this.relation();
    // Of its own: update() writes every new entry of a list, and save() of the row writes those of the model's list itself.
    const written = new MetadataRelation<MetadataModel<unknown>, ModelBase>(this.row, this.spec.model.getRelationDescriptor(this.spec.relation));
    const driver = this.row.driver();
    await driver.transaction(async () => {
      for (const field of fields) {
        const key = storageKey(field.Key);
        const value = values.get(field.Key);
        if (value === null) await list.delete(key);
        else written.push(this.newRow(key, field.Type, value));
      }
      await written.update();
      // Without them a later sync() of the list deletes the values.
      list.remove((m) => written.some((w) => w.Key === m.Key));
      list.push(...written);
      await driver.Transactions.afterCommit(() => this.settle(values, fields));
    });
  }

  protected settle(values: ReadonlyMap<string, unknown>, fields: readonly CustomFieldDefinition[]): void {
    for (const { Key, Type } of fields) {
      const value = values.get(Key);
      if (value === null) this.Stored?.delete(Key);
      else this.Stored?.set(Key, FIELD_TYPES[Type].toStored(value));
      // Set again in the meantime: still unsaved.
      if (this.Changes.get(Key) === value) this.Changes.delete(Key);
    }
  }

  /** Awaited at the call, because the service has an async dependency and a row is made without one. */
  protected async service(): Promise<CustomFieldDefinitions> {
    return await this.row.Container.resolve(CustomFieldDefinitions);
  }

  protected relation(): ValueRelation {
    const relation: unknown = Reflect.get(this.row, this.spec.relation);
    if (!isValueRelation(relation)) {
      throw new InvalidOperation(`custom fields of ${this.spec.entity}: ${this.spec.relation} is not a MetadataRelation`);
    }
    return relation;
  }

  protected newRow(key: string, type: CustomFieldType, value: unknown): MetadataModel<unknown> {
    const row = new this.spec.metadata();
    row.Key = key;
    row.Value = FIELD_TYPES[type].toStored(value);
    // After Value, whose setter derives a Type.
    row.Type = FIELD_TYPES[type].stored;
    return row;
  }
}
