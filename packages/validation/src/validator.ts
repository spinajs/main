import { Autoinject, Container, AsyncService, Singleton } from '@spinajs/di';
import { Ajv } from 'ajv';
import addFormats from 'ajv-formats';
import { addKeywordPluginsOnUse, Config } from '@spinajs/configuration';
import { IValidationError, ValidationFailed, sanitizeError } from './exceptions/index.js';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { SCHEMA_SYMBOL } from './decorators.js';
import { IValidationOptions, SchemaSource, ISchemaObject } from './types.js';
import { Logger, Log } from '@spinajs/log-common';
import { addSafeKeywords, dropNonFiniteDuplicates, isTooDeep, nonFiniteErrors, TOO_DEEP_ERROR } from './keywords.js';
import { isStandardSchema, standardOutcome, type StandardResult, type StandardSchemaV1 } from './standard-schema.js';
import { isThenable } from '@spinajs/util';
import { addSpinajsFormats } from './formats.js';

// import default souces
import './sources.js';
// The package index loads no Bootstrapper: the schema module registers itself.
import './schemas/validation.js';

// The members of the strict Ajv instance used here; `Validator` stays `any` for subclasses.
interface StrictAjv {
  addSchema(schema: object, key: string, meta?: boolean, validateSchema?: boolean): unknown;
  removeSchema(key: string): unknown;
  validateSchema(schema: object, throwError: true): unknown;
}

/**
 * At most about 90 MB: a schema of 20 fields keeps some 45 KB. Up to 2000 schemas in use are compiled once, eg. those of
 * 330 tenants with 3 models and 2 schemas each; above that any call may have to compile.
 */
const MAX_RUNTIME_SCHEMAS = 2000;

export const DEFAULT_STRICT_ID_PREFIXES: readonly string[] = ['authn.', 'authz.'];

const syntheticError = (keyword: string, message: string): IValidationError =>
  ({
    keyword,
    instancePath: '',
    schemaPath: '',
    params: {},
    message,
  } as IValidationError);

@Singleton()
export class DataValidator extends AsyncService {
  @Config('validation')
  public Options: IValidationOptions;

  @Autoinject(SchemaSource)
  protected Sources: SchemaSource[];

  @Logger('validation')
  protected Log: Log;

  /**
   * We ignore this error because ajv have problems with
   * commonjs / esm default exports
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected Validator: any;

  private StrictAjvInstance?: StrictAjv;

  /** The instance of schemas made at run time, and those schemas by their JSON text. */
  private Runtime?: { ajv: StrictAjv; schemas: Map<string, ISchemaObject> };

  private AjvConfig: object = {};

  // What a strict instance created later must hold: every schema `addSchema` put on `Validator`.
  private Registered = new Map<string, object>();

  protected StrictIdPrefixes: readonly string[] = DEFAULT_STRICT_ID_PREFIXES;

  @Autoinject()
  protected Container: Container;

  public async resolve() {
    if (!this.Sources || this.Sources.length === 0) {
      throw new InvalidOperation('No schema sources avaible. Register any in DI container');
    }

    // An object `strict` holds the strict schema ids; a boolean or 'log' is still Ajv's own strict mode.
    const { strict, ...ajvOptions } = this.Options;
    const strictIds = typeof strict === 'object' && strict !== null ? strict : undefined;
    const ajvStrict = strictIds ? strictIds.ajvStrict : strict;
    this.StrictIdPrefixes = strictIds?.idPrefixes ?? DEFAULT_STRICT_ID_PREFIXES;

    this.AjvConfig = {
      logger: {
        log: (msg: string) => this.Log.info(msg),
        warn: (msg: string) => this.Log.warn(msg),
        error: (msg: string) => this.Log.error(msg),
      },
      ...ajvOptions,
      ...(ajvStrict === undefined ? {} : { strict: ajvStrict }),
      $data: true,
      // `parentSchema` tells sanitizeError which rules are `$data` refs; no error leaves this class unsanitised.
      verbose: true,
    };

    this.Validator = this.createAjv(this.AjvConfig);

    const pSources = this.Sources.map((x) => x.Load());
    const result = await Promise.all(pSources);

    result
      .reduce((prev, curr) => {
        return prev.concat(curr);
      }, [])
      .filter((s) => {
        if (!s.schema || typeof s.schema !== 'object' || !s.schema.$id) {
          this.Log.error({ file: s.file }, 'Schema at ${file} is empty or has no $id property');
          return false;
        }

        // validate schema can throw sometimes
        try {
          const vResult = this.Validator.validateSchema(s.schema, true);
          if (!vResult) {
            this.Log.error({ file: s.file }, 'Schema at ${file} invalid');

            return false;
          }

          return true;
        } catch (err) {
          this.Log.error({ error: err, file: s.file }, 'Schema at ${file} invalid');
          return false;
        }
      })
      // Just checked against the meta-schema: Ajv would check it again on add.
      .forEach((s) => this.register(s.schema, s.schema.$id, false));

    await super.resolve();
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected createAjv(options: object): any {
    const ajv = addSpinajsFormats(addFormats.default(new Ajv(options)));

    // Before the plugin hook: a code keyword added after it would install every plugin at once. The safe
    // uniqueItemProperties is defined now, so the plugin install keeps it.
    addSafeKeywords(ajv, { uniqueItemProperties: true });

    // $merge, $patch and the ajv-keywords keywords; after ajv-formats, whose keywords would otherwise install them at once
    addKeywordPluginsOnUse(ajv);

    return ajv;
  }

  /**
   * True when `schema` ( an object or a registered id ) is validated without type coercion.
   */
  public isStrict(schema: object | string): boolean {
    const id = typeof schema === 'string' ? schema : (schema as Record<string, unknown>)?.$id;
    return typeof id === 'string' && this.StrictIdPrefixes.some((prefix) => id.startsWith(prefix));
  }

  public addSchema(schemaObject: object, identifier: string) {
    this.register(schemaObject, identifier);
  }

  // `metaCheck: undefined` leaves the meta-schema check to the `validateSchema` option, as Ajv's own addSchema does.
  private register(schemaObject: object, identifier: string, metaCheck?: false) {
    if (this.hasSchema(identifier)) {
      this.Log.warn({ schema: identifier }, 'Schema ${schema} already registered, skipping');
      return;
    }

    // Both instances hold every schema, so a $ref from a strict schema resolves on the strict one.
    this.Validator.addSchema(schemaObject, identifier, undefined, metaCheck);
    this.Registered.set(identifier, schemaObject);
    this.StrictAjvInstance?.addSchema(schemaObject, identifier, undefined, false);
    this.Runtime?.ajv.addSchema(schemaObject, identifier, undefined, false);
    this.Log.trace({ schema: identifier }, 'Schema ${schema} added !');
  }

  /**
   * Same options and schemas as `Validator`, with `coerceTypes: false`; used for schemas whose `$id` has a strict prefix.
   * Built on first access, which most apps never make at boot.
   */
  protected get StrictValidator(): StrictAjv {
    return (this.StrictAjvInstance ??= this.createStrictAjv());
  }

  private createStrictAjv(): StrictAjv {
    if (!this.Validator) throw new InvalidOperation('StrictValidator is built from the options resolve() reads; call super.resolve() first');
    const strict = this.createAjv({ ...this.AjvConfig, coerceTypes: false }) as StrictAjv;
    for (const [identifier, schema] of this.Registered) {
      strict.addSchema(schema, identifier, undefined, false);
    }
    return strict;
  }

  /** The kept copy of an equal schema, else a new one, without its `$id`, and the instance that compiles it. */
  private runtimeSchema(schema: object): { ajv: StrictAjv; schema: ISchemaObject } {
    const text = JSON.stringify(schema);
    const kept = this.Runtime?.schemas.get(text);
    if (this.Runtime && kept) return { ajv: this.Runtime.ajv, schema: kept };

    // Ajv frees compiled schemas only with the whole instance: removeSchema() keeps their code.
    if (!this.Runtime || this.Runtime.schemas.size >= MAX_RUNTIME_SCHEMAS) {
      this.Runtime = { ajv: this.createStrictAjv(), schemas: new Map() };
    }
    // A copy, because Ajv finds a compiled schema by its object and the caller can change that.
    const { $id: _id, ...copy } = JSON.parse(text) as Record<string, unknown>;
    // Ajv checks an object against the meta-schema only the first time it gets it: a broken one must not be kept.
    this.Runtime.ajv.validateSchema(copy, true);
    this.Runtime.schemas.set(text, copy as ISchemaObject);
    return { ajv: this.Runtime.ajv, schema: copy as ISchemaObject };
  }

  /**
   * Removes schema from validator. Does nothing if schema is not registered.
   *
   * @param schemaId - id of schema to remove
   */
  public removeSchema(schemaId: string): void {
    if (this.hasSchema(schemaId)) {
      this.Validator.removeSchema(schemaId);
      this.Registered.delete(schemaId);
      this.StrictAjvInstance?.removeSchema(schemaId);
      // Compiled schemas hold what their `$ref` led to, so they would keep the removed rules.
      this.Runtime = undefined;
      this.Log.trace({ schema: schemaId }, 'Schema ${schema} removed !');
    }
  }

  /**
   *
   * Checks if schema is loaded ( from file )
   *
   * @param schemaId - schema id to check
   * @returns  true if schema is loaded, false otherwise
   */
  public hasSchema(schemaId: string): boolean {
    return !!this.Validator.getSchema(schemaId);
  }

  public getSchema(schemaId: string): Record<string, unknown> | undefined {
    return this.Validator.getSchema(schemaId)?.schema;
  }

  /**
   * Tries to validate given data. When schema cannot be resolved ( unknown schema id,
   * object without `@Schema` decorator ) or data is null / undefined / a class, validation FAILS
   * with a synthetic `empty_schema` / `invalid_argument` error.
   *
   * @param data - data to validate. Function will try to extract schema attached to object via `@Schema` decorator
   *
   */
  public tryValidate(data: object): [boolean, IValidationError[] | null];
  /**
   * Tries to validate given data
   *
   * @param  schemaKeyRef - key, ref or schema object
   * @param  data - to be validated
   * @param  options - `coerceTypes: false` validates without type coercion, as for a strict schema id
   */
  public tryValidate(schema: object | string, data: object, options?: { coerceTypes?: false }): [boolean, IValidationError[] | null];
  public tryValidate(schemaOrData: object | string, data?: object, options?: { coerceTypes?: false }): [boolean, IValidationError[] | null] {
    return this.tryValidateInternal(arguments.length > 1, schemaOrData, data, options?.coerceTypes === false ? this.StrictValidator : undefined);
  }

  /**
   * Like `tryValidate(schema, data, { coerceTypes: false })`, for a JSON Schema that the application builds while it runs,
   * eg. from rows of a database. Schemas with the same JSON text are compiled once, and the compiled ones do not pile up.
   */
  public tryValidateRuntimeSchema(schema: Record<string, unknown>, data: object): [boolean, IValidationError[] | null] {
    const runtime = this.runtimeSchema(schema);
    return this.tryValidateInternal(true, runtime.schema, data, runtime.ajv);
  }

  private isStrictCall(hasSchemaArg: boolean, schemaOrData: object | string, schema: ISchemaObject): boolean {
    return this.isStrict(schema) || (hasSchemaArg && typeof schemaOrData === 'string' && this.isStrict(schemaOrData));
  }

  // A class or a callable schema passed alone is a schema whose data was forgotten, not data.
  private dataOf(hasSchemaArg: boolean, schemaOrData: object | string, data?: object): object | string | undefined {
    if (hasSchemaArg) return data;
    return typeof schemaOrData === 'function' ? undefined : schemaOrData;
  }

  private tryValidateInternal(hasSchemaArg: boolean, schemaOrData: object | string, data?: object, instance?: StrictAjv): [boolean, IValidationError[] | null] {
    const target = this.dataOf(hasSchemaArg, schemaOrData, data);

    if (target === null || target === undefined) {
      return [false, [syntheticError('invalid_argument', 'data is null or undefined')]];
    }

    const schema = this.resolveSchema(hasSchemaArg, schemaOrData);
    if (!schema) {
      return [false, [syntheticError('empty_schema', 'objects schema is not set')]];
    }

    if (isStandardSchema(schema)) {
      return this.validateStandard(schema, target);
    }

    const ajv = instance ?? (this.isStrictCall(hasSchemaArg, schemaOrData, schema) ? this.StrictValidator : this.Validator);
    let result: unknown;
    try {
      result = ajv.validate(this.uniqueIdSchema(schema, ajv), target);
    } catch (error) {
      if (!isTooDeep(error)) throw error;
      return [false, [{ ...TOO_DEEP_ERROR, params: {} }]];
    }
    if (!result) {
      return [false, this.sanitizedErrors(schema, ajv)];
    }

    const nonFinite = nonFiniteErrors(target, (ajv as { opts?: { allErrors?: unknown } }).opts?.allErrors !== false);
    if (nonFinite.length > 0) {
      return [false, nonFinite];
    }

    return [true, null];
  }

  private validateStandard(schema: StandardSchemaV1, data: unknown): [boolean, IValidationError[] | null] {
    let result: unknown;
    try {
      result = schema['~standard'].validate(data);
    } catch {
      // A library's own error text may quote the offending value.
      return [false, [syntheticError('standardSchema', 'schema validator failed')]];
    }

    if (isThenable(result)) {
      void Promise.resolve(result).catch(() => undefined);
      throw new InvalidOperation(`Standard Schema validator (${schema['~standard'].vendor}) is asynchronous; use validateAsync, synchronous validation cannot await it`);
    }

    return standardOutcome(result as StandardResult<unknown>, data);
  }

  private async validateStandardAsync(schema: StandardSchemaV1, data: unknown): Promise<[boolean, IValidationError[] | null]> {
    try {
      return standardOutcome(await schema['~standard'].validate(data), data);
    } catch {
      return [false, [syntheticError('standardSchema', 'schema validator failed')]];
    }
  }

  /**
   * Checks that `schema` is ITSELF a valid JSON Schema - the meta-schema check, plus a compile
   * attempt, because the two catch different things: the meta-schema accepts any string as a
   * `format`, and only compiling discovers that no such format is registered.
   *
   * For schemas that arrive at runtime ( stored in a column, sent by a client ) rather than
   * shipped with the code, so a malformed one is refused where it is written instead of throwing
   * later, at every attempt to validate data against it.
   */
  public validateSchema(schema: object): [boolean, IValidationError[] | null] {
    if (schema === null || schema === undefined || typeof schema !== 'object') {
      return [false, [syntheticError('invalid_argument', 'schema is null, undefined or not an object')]];
    }

    try {
      const isValid = this.Validator.validateSchema(schema) as boolean;

      if (!isValid) {
        return [false, this.sanitizedErrors()];
      }

      // meta-valid but uncompilable - an unknown `format`, an unresolvable `$ref`
      // compile() registers a `$id` in Ajv, which would clash with an already registered schema
      const { $id, ...unregistered } = schema as Record<string, unknown>;
      this.Validator.compile(unregistered);

      return [true, null];
    } catch (err) {
      return [false, [syntheticError('invalid_schema', (err as Error).message)]];
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private sanitizedErrors(schema?: object, ajv: any = this.Validator): IValidationError[] {
    // Written back, so a subclass reading `Validator.errors` sees neither the duplicate nor the marker.
    const instance = ajv as { errors?: IValidationError[] | null };
    const errors = dropNonFiniteDuplicates(instance.errors ?? []);
    instance.errors = errors;
    return errors.map((error) => sanitizeError(error, schema));
  }

  /**
   * Internal method to get the schema being used for validation
   */
  private resolveSchema(hasSchemaArg: boolean, schemaOrData: object | string): ISchemaObject | null {
    if (!hasSchemaArg) {
      return this.extractSchema(schemaOrData) ?? null;
    }

    if (typeof schemaOrData === 'string') {
      /* eslint-disable */
      return ((this.Validator.getSchema(schemaOrData) as any)?.schema as ISchemaObject) ?? null;
      /* eslint-enable */
    }

    // Callable Standard Schemas (ArkType) are functions too, so this must come before the class branch.
    if (isStandardSchema(schemaOrData)) {
      return schemaOrData as unknown as ISchemaObject;
    }

    if (typeof schemaOrData === 'function') {
      return this.extractSchema(schemaOrData) ?? null;
    }

    return schemaOrData as ISchemaObject;
  }

  // Ajv registers an inline schema's `$id` globally; a different object reusing a taken `$id` would throw.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private uniqueIdSchema(schema: ISchemaObject, ajv: any): ISchemaObject {
    const id = (schema as Record<string, unknown>).$id;
    if (typeof id !== 'string' || !ajv.getSchema(id) || ajv.getSchema(id)?.schema === schema) {
      return schema;
    }

    let copy = this.unregisteredSchemas.get(schema);
    if (!copy) {
      const { $id, ...rest } = schema as Record<string, unknown>;
      copy = rest as ISchemaObject;
      this.unregisteredSchemas.set(schema, copy);
    }
    return copy;
  }

  private unregisteredSchemas = new WeakMap<object, ISchemaObject>();

  public extractSchema(object: any) {
    if (object === null || object === undefined) {
      return undefined as unknown as ISchemaObject;
    }
    return (Reflect.getMetadata(SCHEMA_SYMBOL, object) as ISchemaObject) ?? (object.prototype ? (Reflect.getMetadata(SCHEMA_SYMBOL, object.prototype) as ISchemaObject) : (undefined as unknown as ISchemaObject));
  }

  /**
   * Validate given data. When failed, exception is thrown
   *s
   * @param data - data to validate. Function will try to extract schema attached to object via `@Schema` decorator
   * @throws {@link InvalidArgument | ValidationFailed }
   */
  public validate(data: object): void;

  /**
   * Validate given data
   *
   * @param  schemaKeyRef - key, ref or schema object
   * @param  data - to be validated
   * @throws {@link InvalidArgumen | ValidationFailed }
   */
  public validate(schema: object | string, data: object): void;
  public validate(schemaOrData: object | string, data?: object): void {
    const hasSchemaArg = arguments.length > 1;
    this.throwIfInvalid(hasSchemaArg, schemaOrData, this.tryValidateInternal(hasSchemaArg, schemaOrData, data));
  }

  /**
   * Like {@link DataValidator.validate}, but awaits asynchronous Standard Schema validators
   * ( e.g. zod `refine(async ...)` ). Use it from already asynchronous code.
   */
  public validateAsync(data: object): Promise<void>;
  public validateAsync(schema: object | string, data: object): Promise<void>;
  public async validateAsync(schemaOrData: object | string, data?: object): Promise<void> {
    const hasSchemaArg = arguments.length > 1;
    const target = this.dataOf(hasSchemaArg, schemaOrData, data);
    const schema = target === null || target === undefined ? null : this.resolveSchema(hasSchemaArg, schemaOrData);
    if (schema && isStandardSchema(schema)) {
      this.throwIfInvalid(hasSchemaArg, schemaOrData, await this.validateStandardAsync(schema, target));
      return;
    }
    this.throwIfInvalid(hasSchemaArg, schemaOrData, this.tryValidateInternal(hasSchemaArg, schemaOrData, data));
  }

  private throwIfInvalid(hasSchemaArg: boolean, schemaOrData: object | string, [isValid, errors]: [boolean, IValidationError[] | null]): void {
    if (isValid) return;
    switch (errors![0]?.keyword) {
      case 'invalid_argument':
        throw new InvalidArgument('data is null or undefined');
      case 'empty_schema':
        throw new InvalidArgument('objects schema is not set');
      default:
        throw new ValidationFailed('validation error', errors ?? [], this.resolveSchema(hasSchemaArg, schemaOrData));
    }
  }
}
