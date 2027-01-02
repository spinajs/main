import { Autoinject, Injectable, Singleton } from '@spinajs/di';
import { InvalidArgument, ResourceDuplicated, ResourceNotFound } from '@spinajs/exceptions';
import type { ISelectQueryBuilder, IWhereBuilder, MetadataModel, WhereFunction } from '@spinajs/orm';
import { DataValidator, ValidationFailed } from '@spinajs/validation';
import { CustomFieldModels } from './custom-field-models.js';
import type { CustomFieldsSpec, MetadataRows } from './custom-field-models.js';
import type { CustomFieldChange, CustomFieldChangeOptions, CustomFieldInput } from './definition-input.js';
import { CustomFieldDefinitionSet } from './definition-set.js';
import type { CustomFieldsMode } from './definition-set.js';
import { CustomFieldValuesUnreadable } from './errors.js';
import { CustomFieldDefinition } from './models/CustomFieldDefinition.js';
import { OPERATORS, filterByStoredValue } from './query.js';
import { CHOICE_VALUE, CUSTOM_FIELD_KEY, CUSTOM_FIELD_TYPES, FIELD_TYPES, clientForm, storageKey } from './types.js';
import type { CustomFieldOperator, CustomFieldType, ICustomFieldOptions } from './types.js';

const MAX_CHOICES = 200;

/** The types a field can change to while its stored values stay readable. */
const COMPATIBLE: Readonly<Partial<Record<CustomFieldType, readonly CustomFieldType[]>>> = {
  string: ['text'],
  text: ['string'],
  enum: ['string', 'text'],
  integer: ['number'],
};

const hasChoices = (type: CustomFieldType): boolean => type === 'enum' || type === 'multi-enum';
const isAbove = (min: unknown, max: unknown): boolean => typeof min === 'number' && typeof max === 'number' && min > max;

// Registered, not only a singleton: a row resolves it from its connection's child container.
@Singleton()
@Injectable()
export class CustomFieldDefinitions {
  @Autoinject(CustomFieldModels)
  protected Models: CustomFieldModels;

  @Autoinject(DataValidator)
  protected Validator: DataValidator;

  /**
   * The fields defined for `entity`, read from the database on each call.
   *
   * @throws ResourceNotFound when no model takes custom fields as `entity`
   */
  public async of(entity: string): Promise<CustomFieldDefinitionSet> {
    this.specOf(entity);
    return new CustomFieldDefinitionSet(entity, await CustomFieldDefinition.where({ Entity: entity }).orderBy('Position').orderBy('Key'));
  }

  public async define(entity: string, input: CustomFieldInput): Promise<CustomFieldDefinition> {
    this.specOf(entity);
    this.check(input);
    const current = await this.of(entity);
    this.refuseTaken(current, input.key);
    const definition = new CustomFieldDefinition({ Entity: entity });
    this.assign(definition, { ...input, position: input.position ?? Math.max(0, ...current.fields.map((f) => f.Position)) + 1 });
    await definition.insert();
    return definition;
  }

  /** Changes a field in one transaction with its stored values: a new key renames them, a new type must be able to read them. */
  public async change(entity: string, key: string, change: CustomFieldChange, options: CustomFieldChangeOptions = {}): Promise<CustomFieldDefinition> {
    const spec = this.specOf(entity);
    const current = await this.of(entity);
    const definition = this.definitionOf(current, key);
    const type = change.type ?? definition.Type;
    const next: CustomFieldInput = {
      key: change.key ?? key,
      type,
      labels: change.labels ?? definition.Labels,
      options: change.options ?? this.keptOptions(definition, type),
      required: change.required ?? definition.Required,
      default: change.default === undefined ? definition.Default : change.default,
      filterable: change.filterable ?? definition.Filterable,
      sortable: change.sortable ?? definition.Sortable,
      searchable: change.searchable ?? definition.Searchable,
      position: change.position ?? definition.Position,
    };
    this.check(next);
    if (next.key !== key) this.refuseTaken(current, next.key);

    await CustomFieldDefinition.transaction(async () => {
      if (type !== definition.Type) await this.followTypeChange(spec, definition, type, options.force === true);
      if (next.key !== key) await this.rewriteValues(spec, key, { Key: storageKey(next.key) });
      this.assign(definition, next);
      await definition.update();
    });
    return definition;
  }

  /** Deletes a field and its stored values in one transaction. */
  public async remove(entity: string, key: string): Promise<void> {
    const spec = this.specOf(entity);
    const definition = this.definitionOf(await this.of(entity), key);
    await CustomFieldDefinition.transaction(async () => {
      await this.deleteValues(spec, key);
      await definition.destroy();
    });
  }

  /**
   * Checks values by field key, in the form a client sends, where `null` removes the value of an optional field.
   *
   * @throws ValidationFailed with the path `/<key>` of each refused value
   */
  public validateValues(definitions: CustomFieldDefinitionSet, values: Record<string, unknown>, mode: CustomFieldsMode): void {
    const schema = definitions.valuesSchema(mode);
    // Left out, not allowed by the schema: an `anyOf` with null would answer three errors for one refused value.
    const present = Object.fromEntries(Object.entries(values).filter(([key, value]) => value !== null || definitions.get(key)?.Required !== false));
    const [valid, errors] = this.Validator.tryValidateRuntimeSchema(schema, present);
    if (!valid) throw new ValidationFailed(`custom fields of ${definitions.entity} are invalid`, errors ?? [], schema);
  }

  /**
   * The condition of one field, for `where()`, `orWhere()` and the where groups of a query of the field's model.
   * `whereCustomField()` adds the same one to a select.
   *
   * @param value - as a client sends it, or a Luxon DateTime; `between`, `in`, `in-set` and their negations take a list
   * @throws InvalidArgument when the type of the field does not take the operator or the value, and from the query when
   *   it reads another model
   */
  public condition(field: CustomFieldDefinition, operator: CustomFieldOperator, value?: unknown): WhereFunction<unknown> {
    const values = this.operands(field, operator, value);
    const models = this.Models;
    return function (this: IWhereBuilder<unknown>): void {
      filterByStoredValue(this, models.specFor('Model' in this ? this.Model : undefined, field), field, operator, values);
    };
  }

  protected operands(field: CustomFieldDefinition, operator: CustomFieldOperator, value: unknown): unknown[] {
    const refuse = (reason: string) => new InvalidArgument(`custom field ${field.Key} (${field.Type}) ${reason}`, field.Key);
    if (!FIELD_TYPES[field.Type].operators.includes(operator)) throw refuse(`does not take the operator ${operator}`);
    const { takes } = OPERATORS[operator];
    if (takes === 'nothing') return [];
    if (takes !== 'one' && !(Array.isArray(value) && (takes === 'list' || value.length === 2))) {
      throw refuse(`takes a list of ${takes === 'pair' ? 'two ' : ''}values for ${operator}`);
    }
    return (Array.isArray(value) && takes !== 'one' ? value : [value]).map((v: unknown) => {
      const compared = this.comparedValue(field, v);
      if (compared === null) throw refuse(`got a value that it cannot be compared with by ${operator}`);
      return compared;
    });
  }

  /** What a condition binds for `value`; null, which would compile to IS NULL, when it is no value of the field. */
  protected comparedValue({ Type, Options }: CustomFieldDefinition, value: unknown): unknown {
    const type = FIELD_TYPES[Type];
    const form = clientForm(Type, value);
    return this.accepts(type.operand(Options ?? {}), form) ? type.compared(form) : null;
  }

  protected accepts(schema: Record<string, unknown>, value: unknown): boolean {
    return this.Validator.tryValidateRuntimeSchema({ type: 'object', required: ['value'], properties: { value: schema } }, { value })[0];
  }

  protected specOf(entity: string): CustomFieldsSpec {
    const spec = this.Models.byEntity(entity);
    if (spec === undefined) throw new ResourceNotFound(`no model takes custom fields as ${entity}`);
    return spec;
  }

  protected definitionOf(current: CustomFieldDefinitionSet, key: string): CustomFieldDefinition {
    const definition = current.get(key);
    if (definition === undefined) throw new ResourceNotFound(`custom field ${key} of ${current.entity} does not exist`);
    return definition;
  }

  protected refuseTaken(current: CustomFieldDefinitionSet, key: string): void {
    if (current.get(key) !== undefined) throw new ResourceDuplicated(`custom field ${key} of ${current.entity} already exists`);
  }

  protected assign(definition: CustomFieldDefinition, input: CustomFieldInput): void {
    definition.fill({
      Key: input.key,
      Type: input.type,
      Labels: input.labels,
      Options: input.options ?? null,
      Required: input.required ?? false,
      Default: input.default ?? null,
      Filterable: input.filterable ?? false,
      Sortable: input.sortable ?? false,
      Searchable: input.searchable ?? false,
      Position: input.position,
    });
  }

  /** An enum that becomes a text field keeps its values, not its choices. */
  protected keptOptions(definition: CustomFieldDefinition, type: CustomFieldType): ICustomFieldOptions | undefined {
    if (definition.Options === null || hasChoices(type)) return definition.Options ?? undefined;
    const { choices: _choices, ...rest } = definition.Options;
    return rest;
  }

  protected async followTypeChange(spec: CustomFieldsSpec, definition: CustomFieldDefinition, to: CustomFieldType, force: boolean): Promise<void> {
    const { Key: key, Type: from } = definition;
    if (COMPATIBLE[from]?.includes(to)) {
      if (FIELD_TYPES[from].stored !== FIELD_TYPES[to].stored) await this.rewriteValues(spec, key, { Type: FIELD_TYPES[to].stored });
      return;
    }
    if (force) {
      await this.deleteValues(spec, key);
      return;
    }
    const count = await spec.metadata.query().where('Key', storageKey(key)).whereIn(spec.foreignKey, this.owners(spec)).selectCount();
    if (count > 0) {
      throw new CustomFieldValuesUnreadable(`custom field ${key} of ${spec.entity} has ${count} stored value(s) that a ${to} field cannot read; change it with { force: true } to delete them`);
    }
  }

  /**
   * The owners whose values follow a definition. A query of the owner model, so a filter another package puts on that
   * model narrows the writes below too. Deleted and archived rows can come back, so they are included.
   */
  protected owners(spec: CustomFieldsSpec): ISelectQueryBuilder {
    return spec.model.query().withDeleted().withArchived().select(spec.primaryKey);
  }

  protected async rewriteValues(spec: CustomFieldsSpec, key: string, columns: Partial<Pick<MetadataModel<unknown>, 'Key' | 'Type'>>): Promise<void> {
    await spec.metadata.update<MetadataRows>(columns).where('Key', storageKey(key)).whereIn(spec.foreignKey, this.owners(spec));
  }

  protected async deleteValues(spec: CustomFieldsSpec, key: string): Promise<void> {
    await spec.metadata.destroy().where('Key', storageKey(key)).whereIn(spec.foreignKey, this.owners(spec));
  }

  protected check(input: CustomFieldInput): void {
    const { key, type, options = {} } = input;
    if (!CUSTOM_FIELD_KEY.test(key)) {
      throw new InvalidArgument(`custom field key ${JSON.stringify(key)} must match ${CUSTOM_FIELD_KEY.source}`, 'key');
    }
    if (!CUSTOM_FIELD_TYPES.includes(type)) {
      throw new InvalidArgument(`custom field ${key}: type must be one of ${CUSTOM_FIELD_TYPES.join(', ')}`, 'type');
    }
    if (!Object.values(input.labels).some((label) => label.trim() !== '')) {
      throw new InvalidArgument(`custom field ${key} needs a label in at least one language`, 'labels');
    }
    this.checkChoices(key, type, options);
    if (input.sortable === true && !FIELD_TYPES[type].sortable) {
      throw new InvalidArgument(`custom field ${key}: a ${type} field cannot be sortable`, 'sortable');
    }
    if (input.searchable === true && !FIELD_TYPES[type].searchable) {
      throw new InvalidArgument(`custom field ${key}: a ${type} field cannot be searchable, only string and text fields can`, 'searchable');
    }
    this.checkValues(input);
  }

  protected checkChoices(key: string, type: CustomFieldType, options: ICustomFieldOptions): void {
    const values = (options.choices ?? []).map((c) => c.value);
    if (!hasChoices(type)) {
      if (values.length > 0) throw new InvalidArgument(`custom field ${key}: a ${type} field takes no choices`, 'options.choices');
      return;
    }
    if (values.length < 1 || values.length > MAX_CHOICES || new Set(values).size !== values.length || !values.every((v) => CHOICE_VALUE.test(v))) {
      throw new InvalidArgument(`custom field ${key} needs 1 to ${MAX_CHOICES} unique choices, each matching ${CHOICE_VALUE.source}`, 'options.choices');
    }
  }

  protected checkValues({ key, type, options = {}, default: value }: CustomFieldInput): void {
    const schema = FIELD_TYPES[type].schema(options);
    const [usable] = this.Validator.validateSchema(schema);
    if (!usable || isAbove(schema.minLength, schema.maxLength) || isAbove(schema.minimum, schema.maximum)) {
      throw new InvalidArgument(`custom field ${key}: no ${type} value can match its options`, 'options');
    }
    if (value === undefined || value === null) return;
    if (!this.accepts(schema, value)) throw new InvalidArgument(`custom field ${key}: the default is not a valid ${type} value`, 'default');
  }
}
