import type { Options } from 'ajv';

export interface ISchema {
  schema: ISchemaObject;
  file?: string;
}

export interface ISchemaObject {
  $id: string;
  [key: string]: any;
}

export abstract class SchemaSource {
  public abstract Load(): Promise<ISchema[]>;
}

/** The `validation` configuration key: every option of Ajv, with `strict` extended. */
export interface IValidationOptions extends Omit<Options, 'strict'> {
  /**
   * Schemas whose `$id` starts with one of `idPrefixes` are validated without type coercion.
   * Default: `['authn.', 'authz.']`. A boolean or `'log'` is Ajv's own strict mode, as before.
   */
  strict?: IStrictValidationOptions | boolean | 'log';
}

export interface IStrictValidationOptions {
  idPrefixes: string[];

  /** Ajv's own `strict` mode option, for when `strict` holds the id prefixes */
  ajvStrict?: boolean | 'log';
}
