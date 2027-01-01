import { token } from '@spinajs/di';
import type { ModelBase, ModelDeclaration } from '@spinajs/orm';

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
