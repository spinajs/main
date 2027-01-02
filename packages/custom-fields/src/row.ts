import { DI } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { Orm, extendModel, updateModelDescriptor } from '@spinajs/orm';
import type { IComputedProperty, ModelBase, ModelBaseClass, ModelMembers } from '@spinajs/orm';
import { CustomFieldModels } from './custom-field-models.js';
import { CUSTOM_FIELDS_PROPERTY, DECLARED_CUSTOM_FIELD_MODELS } from './declaration.js';
import type { CustomFieldsOptions } from './declaration.js';
import { CustomFieldValues } from './values.js';

/** The interface the rows of a marked model take: `export interface Customer extends CustomFieldsRow {}` above the class. */
export interface CustomFieldsRow {
  /** The custom fields of this row. Nothing is read before `load()`. */
  customFields(): CustomFieldValues;
  // `_`: dehydrate() copies the other own properties of a row whose table was missing at the boot.
  /** Set by the first `customFields()`. Not a column. */
  _customFields?: CustomFieldValues;
}

export const isCustomFieldsRow = (row: ModelBase): row is ModelBase & CustomFieldsRow => row.ModelDescriptor?.CustomFields !== undefined;

const CUSTOM_FIELDS: ModelMembers = {
  onRow(this: ModelBase): CustomFieldValues {
    const spec = this.Container.resolve(CustomFieldModels).of(this.constructor);
    if (!isCustomFieldsRow(this) || spec === undefined) throw new InvalidOperation(`${this.constructor.name} is not marked @CustomFields()`);
    return (this._customFields ??= new CustomFieldValues(this, spec));
  },
};

const META: IComputedProperty = {
  schema: { type: 'object', additionalProperties: true, description: 'Custom fields by key' },
  dehydrate: (row) => (isCustomFieldsRow(row) ? row._customFields?.toObject() : undefined),
};

/** `@CustomFields()` for a model of another package. Call it before the application boots, like a decorator. `customFields()` is not typed then. */
export function registerCustomFields(model: ModelBaseClass, options: CustomFieldsOptions = {}): void {
  // CustomFieldModels indexes the marked models once per Orm.
  if (DI.get(Orm) !== undefined) {
    throw new InvalidOperation(`${model.name}: mark custom fields before the application boots`);
  }
  const relation = options.relation ?? 'Metadata';
  updateModelDescriptor(model, (descriptor) => {
    if (!descriptor.Relations.has(relation)) {
      throw new InvalidArgument(`custom fields of ${model.name}: it has no relation ${relation}; name its MetadataRelation with { relation }`);
    }
    if (descriptor.Relations.has(CUSTOM_FIELDS_PROPERTY)) {
      throw new InvalidArgument(`custom fields of ${model.name}: they are answered under '${CUSTOM_FIELDS_PROPERTY}', and the model has a relation of that name`);
    }
    extendModel(model, 'customFields', CUSTOM_FIELDS);
    descriptor.ComputedProperties.set(CUSTOM_FIELDS_PROPERTY, META);
    descriptor.CustomFields = Object.freeze({ model, relation, entity: options.entity });
  });
  if (!(DI.getRegisteredTypes<unknown>(DECLARED_CUSTOM_FIELD_MODELS.key) ?? []).includes(model)) {
    DI.register(model).asToken(DECLARED_CUSTOM_FIELD_MODELS);
  }
}

/**
 * Marks a model whose metadata relation holds custom fields and gives its rows `customFields()`.
 * The class declares the typing; the signature refuses one that does not.
 */
export function CustomFields(options?: CustomFieldsOptions): <M extends ModelBaseClass<ModelBase & CustomFieldsRow>>(target: M) => void {
  return (target) => registerCustomFields(target, options);
}
