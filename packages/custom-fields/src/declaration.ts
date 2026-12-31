import { DI, token } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { Orm, updateModelDescriptor } from '@spinajs/orm';
import type { ModelBase, ModelBaseClass, ModelDeclaration } from '@spinajs/orm';

export interface CustomFieldsOptions {
  /** The model's `MetadataRelation` that holds the values; default `Metadata`. */
  readonly relation?: string;
  /** Names the model in the definitions; default its table name. */
  readonly entity?: string;
}

/** What `@CustomFields()` and `registerCustomFields()` write on a model descriptor. */
export interface CustomFieldsDeclaration extends ModelDeclaration {
  readonly relation: string;
  /** Undefined: the table name of the model. */
  readonly entity: string | undefined;
}

declare module '@spinajs/orm' {
  interface IModelDescriptor {
    CustomFields?: CustomFieldsDeclaration;
  }
}

/** Every class `@CustomFields()` and `registerCustomFields()` declared, as `@Model()` records models under `MODELS`. */
export const DECLARED_CUSTOM_FIELD_MODELS = token<ModelBase>('__custom_field_models__');

/** The property a model's custom fields are answered under. */
export const CUSTOM_FIELDS_PROPERTY = 'meta';

/** `@CustomFields()` for a model of another package. Call it before the application boots, like a decorator. */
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
    descriptor.CustomFields = Object.freeze({ model, relation, entity: options.entity });
  });
  if (!(DI.getRegisteredTypes<unknown>(DECLARED_CUSTOM_FIELD_MODELS.key) ?? []).includes(model)) {
    DI.register(model).asToken(DECLARED_CUSTOM_FIELD_MODELS);
  }
}

/** Marks a model whose metadata relation holds custom fields. */
export function CustomFields(options?: CustomFieldsOptions): <M extends ModelBaseClass>(target: M) => void {
  return (target) => registerCustomFields(target, options);
}
