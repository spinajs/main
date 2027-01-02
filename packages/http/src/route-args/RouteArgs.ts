import { DI, Autoinject, type TypedArray, isClass, isTypedArray } from '@spinajs/di';
import { IRouteParameter, IRouteCall, IRoute, Request } from './../interfaces.js';
import * as express from 'express';
import { ArgHydrator } from './ArgHydrator.js';
import { ArgInputFilter } from '../arg-input-filter.js';
import _ from 'lodash';
import { DataValidator, ValidationFailed } from '@spinajs/validation';
import { InvalidArgument } from '@spinajs/exceptions';
import { derivedValidatorOf, scalarSchemaTypeOf, type DerivedArgCheck, type ScalarSchemaType } from './manifest-schema.js';
import { ROUTE_ARG_SCHEMA } from '../schemas/RouteArgsSchemas.js';

interface ScalarRuntimeType {
  type: StringConstructor | NumberConstructor | BooleanConstructor;
  /** The framework default of a declared `x?: T`, the `RouteParamSchema` the decorator gives it. */
  schema: object;
}

const SCALAR_RUNTIME_TYPES: Record<ScalarSchemaType, ScalarRuntimeType> = {
  string: { type: String, schema: ROUTE_ARG_SCHEMA.String },
  number: { type: Number, schema: ROUTE_ARG_SCHEMA.Number },
  integer: { type: Number, schema: ROUTE_ARG_SCHEMA.Number },
  boolean: { type: Boolean, schema: ROUTE_ARG_SCHEMA.Boolean },
};

/**
 * Extracts schema from runtime type. Handles TypedArray by extracting
 * schema from underlying type and wrapping it in array schema.
 * This is needed because TypeScript loses array element type information at runtime.
 * 
 * @param runtimeType - The runtime type to extract schema from
 * @param validator - DataValidator instance to use for schema extraction
 * @returns The extracted schema or null if not found
 */
export function extractSchemaFromRuntimeType(runtimeType: any, validator: DataValidator): any {
  if (isTypedArray(runtimeType)) {
    const underlyingType = (runtimeType as TypedArray<any>).Type;
    const itemSchema = validator.extractSchema(underlyingType);
    if (itemSchema) {
      return {
        type: 'array',
        items: itemSchema,
      };
    }
    return null;
  }
  return validator.extractSchema(runtimeType);
}

export interface IRouteArgsResult {
  CallData: IRouteCall;
  Args: any;
}

export interface IRouteArgs {
  Priority?: number;

  extract(callData: IRouteCall, callArgs: unknown[], routeParameter: IRouteParameter, req: Request, res: express.Response, route?: IRoute): Promise<IRouteArgsResult>;
}

/** A parameter with the checks that apply to its value. */
interface ArgBinding {
  declared: IRouteParameter;
  /** `declared`, or a copy with the scalar type its schema names. */
  param: IRouteParameter;
  schema: any;
  derived?: DerivedArgCheck;
}

export abstract class RouteArgs implements IRouteArgs {
  @Autoinject()
  protected Validator: DataValidator;

  public Priority?: number;

  public abstract extract(callData: IRouteCall, callArgs: unknown[], routeParameter: IRouteParameter, req: Request, res: express.Response, route?: IRoute): Promise<IRouteArgsResult>;

  protected async tryHydrateParam(arg: any, declaredParameter: IRouteParameter, route: IRoute) {
    const binding = this.bindingOf(declaredParameter, route);

    // Filtered first, so an input filter that removes a required value fails the checks of hydrateFiltered.
    if (arg !== null && arg !== undefined) {
      arg = await this.filterInput(arg, binding.param, route);
    }
    return this.hydrateFiltered(arg, binding);
  }

  /** A whole request part ( `@QueryField()`, `@BodyField()`, ... ) as the class of the parameter. Runs no input filter. */
  protected async wholePart(value: unknown, param: IRouteParameter, route: IRoute): Promise<unknown> {
    return extractSchemaFromRuntimeType(param.RuntimeType, this.Validator) ? this.hydrateFiltered(value, this.bindingOf(param, route)) : this.checkDerived(value, param);
  }

  private bindingOf(declared: IRouteParameter, route: IRoute): ArgBinding {
    // The original parameter: the derived checks are looked up by it.
    const { schema, derived } = this.schemasOf(declared, route);
    return { declared, param: this.withScalarType(declared, schema, derived), schema, derived };
  }

  private async hydrateFiltered(arg: any, { declared: declaredParameter, param: routeParameter, schema, derived }: ArgBinding): Promise<any> {
    // Enforce presence for params explicitly marked `{ required: true }` BEFORE
    // the null/undefined skip below (absent optional params are intentionally
    // not validated). Params without the flag keep the old optional behavior.
    if ((routeParameter.Options as any)?.required === true && (arg === undefined || arg === null || arg === '')) {
      throw new ValidationFailed(`Parameter '${routeParameter.Name}' is required`, [
        {
          propertyName: routeParameter.Name,
          message: `Parameter '${routeParameter.Name}' is required`,
          keyword: 'required',
          params: { missingParameter: routeParameter.Name },
          schemaPath: '#/required',
          instancePath: routeParameter.Name,
        },
      ]);
    }

    let result = null;
    let hydrator = null;

    if (this.isRuntimeType(routeParameter)) {
      // A type that admits `undefined` or `null` gets it as sent; `x?: boolean` keeps its documented `false`.
      const converted = routeParameter !== declaredParameter;
      result = converted && (arg === null || arg === undefined) ? arg : this.fromRuntimeType(routeParameter, arg);

      const scalarSchema = schema || routeParameter.RouteParamSchema;
      // absent optional params are not validated - validator treats null / undefined data as failure
      if (scalarSchema && result !== null && result !== undefined) {
        await this.Validator.validateAsync(scalarSchema, result);
      }
      // JSON Schema has no bigint
      if (derived && result !== null && result !== undefined && typeof result !== 'bigint') {
        derived(result);
      }
    } else {
      hydrator = this.getHydrator(routeParameter);

      // A hydrator reads its own wire format, which the schema derived from the hydrated type does not describe.
      if (derived && !hydrator && arg !== null && arg !== undefined) {
        arg = derived(this.parseJsonArg(arg, routeParameter));
      }

      result = hydrator ? arg : this.tryExtractObject(arg, routeParameter);

      // absent optional params are not validated - validator treats null / undefined data as failure
      if (schema && result !== null && result !== undefined) {
        await this.Validator.validateAsync(schema, result);
      }

      if (hydrator) {
        result = await this.tryHydrateObject(result, routeParameter, hydrator);
      }
    }

    return result;
  }

  /**
   * The explicit schema ( `route.Schema`, the decorator's, the class `@Schema` ) wins. Without one, the schema the
   * manifest derived from the parameter type is checked against the request value ( `derived` ), next to the
   * framework's default for scalars ( `RouteParamSchema` ).
   */
  protected schemasOf(param: IRouteParameter, route: IRoute): { schema: any; derived?: DerivedArgCheck } {
    if (route.Schema && route.Schema[param.Name]) {
      return { schema: route.Schema[param.Name] };
    }
    if (param.Schema) {
      return { schema: param.Schema };
    }

    const classSchema = param.RouteParamSchema ? null : extractSchemaFromRuntimeType(param.RuntimeType, this.Validator);
    return { schema: param.RouteParamSchema || classSchema, derived: classSchema ? undefined : derivedValidatorOf(param) };
  }

  /**
   * Under strictNullChecks TypeScript records `string | undefined` as `Object`, which would be parsed as JSON: header
   * `101` would arrive as a number, `?q=hello` would be refused. A scalar the schema names is read as that scalar.
   */
  protected withScalarType(param: IRouteParameter, schema: unknown, derived: DerivedArgCheck | undefined): IRouteParameter {
    if (param.RuntimeType !== Object) {
      return param;
    }
    if (schema) {
      const scalar = scalarSchemaTypeOf(schema);
      return scalar ? { ...param, RuntimeType: SCALAR_RUNTIME_TYPES[scalar].type } : param;
    }
    if (!derived?.scalar) {
      return param;
    }
    // No explicit schema: the default of `x?: T` applies too, as the derived schema has no `maxLength`.
    const { type, schema: routeParamSchema } = SCALAR_RUNTIME_TYPES[derived.scalar];
    return { ...param, RuntimeType: type, RouteParamSchema: routeParamSchema };
  }

  /** Checks a whole request part ( `@QueryField()`, `@BodyField()`, ... ) against its derived schema. */
  protected checkDerived<T>(value: T, param: IRouteParameter): T {
    const derived = derivedValidatorOf(param);
    if (!derived || value === null || value === undefined) {
      return value;
    }

    // Coercion rewrites what it checks; other arguments and middlewares read req.params and req.headers as sent.
    const checked = _.isPlainObject(value) ? ({ ...value } as T) : value;
    return derived(checked) as T;
  }

  /** What the client sent, JSON parsed when the argument is a class, a typed array, `Object` or `Array`. */
  protected parseJsonArg(arg: unknown, param: IRouteParameter): unknown {
    const type = param.RuntimeType as { name?: unknown } | null | undefined;
    const parsed = isTypedArray(type) || isClass(type) || type?.name === 'Object' || type?.name === 'Array';
    if (!parsed || !_.isString(arg)) {
      return arg;
    }

    try {
      return JSON.parse(arg) as unknown;
    } catch {
      // The parser message quotes the input.
      throw new InvalidArgument(`Argument '${param.Name}' is invalid JSON`, param.Name);
    }
  }

  protected async filterInput(arg: unknown, routeParameter: IRouteParameter, route?: IRoute): Promise<unknown> {
    const filters = (await DI.resolve(Array.ofType(ArgInputFilter))) as ArgInputFilter[];
    if (filters.length === 0) {
      return arg;
    }

    // Filters see JSON objects and arrays parsed, and their output goes on as a string again: hydrators
    // that parse their input themselves keep getting what they got before. Any other string (an ISO date
    // for DateTimeHydrator, bad JSON) reaches the filters and the hydrator as it came.
    let input = arg;
    let parsedFromString = false;
    if (_.isString(input) && !this.isRuntimeType(routeParameter)) {
      try {
        const parsed = JSON.parse(input);
        if (parsed !== null && typeof parsed === 'object') {
          input = parsed;
          parsedFromString = true;
        }
      } catch {}
    }

    for (const filter of filters) {
      input = await filter.filter(input, routeParameter, route);
    }

    return parsedFromString && input !== null && typeof input === 'object' ? JSON.stringify(input) : input;
  }

  protected async tryHydrateObject(arg: any, route: IRouteParameter, hydrator: any) {
    const hInstance = await DI.resolve<ArgHydrator>(hydrator.hydrator, hydrator.options);
    return await hInstance.hydrate(arg, route);
  }

  protected getHydrator(param: IRouteParameter) {
    let hydrator = null;
    if (isTypedArray(param.RuntimeType)) {
      hydrator = Reflect.getMetadata('custom:arg_hydrator', (param.RuntimeType as TypedArray<any>).Type);
    } else {
      hydrator = Reflect.getMetadata('custom:arg_hydrator', param.RuntimeType);
    }

    return hydrator;
  }

  protected tryExtractObject(arg: any, param: IRouteParameter) {
    const value = this.parseJsonArg(arg, param);
    try {
      // TypedArray must be checked BEFORE isClass: a TypedArray instance's
      // constructor is `class TypedArray`, so isClass() reports true for it and
      // would (wrongly) try `new <instance>()`. Handle the typed-array case here.
      if (isTypedArray(param.RuntimeType)) {
        const type = (param.RuntimeType as TypedArray<any>).Type as any;
        if (value === null || value === undefined) {
          return [];
        }
        if (!Array.isArray(value)) {
          // A typed-array param requires a JSON array; a non-array value is a
          // client error (400), not an uncaught TypeError from .map (500).
          throw new InvalidArgument(`Parameter '${param.Name}' must be a JSON array`, param.Name);
        }
        return value.map((x: any) => new type(x));
      }

      return isClass(param.RuntimeType) ? new (param.RuntimeType as any)(value) : value;
    } catch (err) {
      // The class itself may parse JSON in its constructor.
      if (err instanceof Error && err.constructor.name === 'SyntaxError') {
        // The parser message quotes the input.
        throw new InvalidArgument(`Argument '${param.Name}' is invalid JSON`, param.Name);
      }

      // dont care others
      throw err;
    }
  }

  protected isRuntimeType(param: IRouteParameter) {
    return ['String', 'Number', 'BigInt', 'Boolean', 'Undefined', 'Null'].indexOf(param.RuntimeType.name) !== -1;
  }

  private isAbsent(arg: unknown): boolean {
    return arg === undefined || arg === null || arg === '';
  }

  protected fromRuntimeType(param: IRouteParameter, arg: any) {
    switch (param.RuntimeType.name) {
      // query params are always sent as strings, even numbers,
      // we must try to parse them as integers / booleans / objects
      case 'String':
        return arg;
      case 'Number':
        // Only treat truly-absent values as undefined — `0` is a valid number
        // and must not be coerced away (JSON body can carry a literal 0).
        return this.isAbsent(arg) ? undefined : Number(arg);
      case 'BigInt':
        // Absent as for Number: BigInt(null) throws and BigInt('') is 0n.
        if (this.isAbsent(arg)) return undefined;
        try {
          return BigInt(arg);
        } catch {
          throw new InvalidArgument(`Argument '${param.Name}' is not a valid integer`, param.Name);
        }
      case 'Boolean':
        if (this.isAbsent(arg)) return false;
        if (/^(true|1)$/i.test(String(arg))) return true;
        if (/^(false|0)$/i.test(String(arg))) return false;
        throw new InvalidArgument(`Argument '${param.Name}' is not a valid boolean`, param.Name);
      case 'Undefined':
        return undefined;
      case 'Null':
        return null;
    }
  }
}
