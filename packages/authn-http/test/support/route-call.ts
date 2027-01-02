import { AuthenticationFailed, BadRequest, Forbidden, ResourceDuplicated, ResourceNotFound } from '@spinajs/exceptions';
import { CONTROLLED_DESCRIPTOR_SYMBOL, ParameterType, Response, toProblem } from '@spinajs/http';
import type { ErrorStage, IController, IControllerDescriptor, IOnErrorDescriptor, IRoute, Request } from '@spinajs/http';
import type { IContainer } from '@spinajs/di';
import type * as express from 'express';
import { DataValidator, ValidationFailed } from '@spinajs/validation';

import { AuthnAppOriginArg, AuthnClientContextArg, AuthnPrincipalArg, AuthnReauthCredentialsArg, AuthnRequestContextArg, AuthnRequiredSessionArg } from '../../src/args/authn.js';
import { FreshAuthentication } from '../../src/v3/fresh-authentication.js';
import { AuthnIpThrottleMiddleware } from '../../src/middleware/ip-throttle.js';
import { fakeContainer } from '@spinajs/testing';
import { bindContainer } from './bind-container.js';
import { bindConfigurationContainer } from '@spinajs/configuration';

let validator: DataValidator | undefined;

/** The route arguments of this package by the name a parameter asks for, as @spinajs/http finds them. */
const AUTHN_ARGS = new Map([new AuthnClientContextArg(), new AuthnRequiredSessionArg(), new AuthnPrincipalArg(), new AuthnRequestContextArg(), new AuthnReauthCredentialsArg(), bindConfigurationContainer(new AuthnAppOriginArg(), fakeContainer({}))].map((arg) => [arg.constructor.name, arg]));

const priorityOf = (param: { Type: unknown }): number => AUTHN_ARGS.get(String(param.Type))?.Priority ?? 0;

/** A DataValidator with the shipped options (authn.* schemas strict), outside any container. */
async function validatorOf(): Promise<DataValidator> {
  if (validator) return validator;
  const v = new DataValidator();
  const own = (name: string, value: unknown) => Object.defineProperty(v, name, { value, configurable: true, writable: true });
  own('Options', { allErrors: true, removeAdditional: false, useDefaults: true, coerceTypes: true, messages: false, strict: { idPrefixes: ['authn.', 'authz.'] } });
  own('Sources', [{ Load: async () => [] }]);
  own('Log', { info: () => undefined, warn: () => undefined, error: () => undefined, trace: () => undefined, debug: () => undefined });
  await v.resolve();
  validator = v;
  return v;
}

function routeOf(controller: IController, method: string): { route: IRoute; descriptor: IControllerDescriptor } {
  const descriptor = Reflect.getMetadata(CONTROLLED_DESCRIPTOR_SYMBOL, Object.getPrototypeOf(controller)) as IControllerDescriptor;
  const route = descriptor.Routes.get(method);
  if (!route) throw new Error(`${controller.constructor.name} has no route ${method}`);
  return { route, descriptor };
}

/** The parameter names of a method, which @spinajs/http reads from its source when it builds the routes. */
function paramNames(fn: (...args: never[]) => unknown): string[] {
  const src = fn.toString();
  const list = src.slice(src.indexOf('(') + 1, src.indexOf(')'));
  return list.split(',').map((p) => p.trim().split(/[\s=]/)[0]).filter((p) => p !== '');
}

async function argOf(v: DataValidator, route: IRoute, param: IRoute['Parameters'] extends Map<unknown, infer P> ? P : never, name: string, req: Request, args: unknown[], container: IContainer): Promise<unknown> {
  const options = (param.Options ?? {}) as { required?: boolean; key?: string };
  switch (String(param.Type)) {
    case String(ParameterType.FromBody): {
      if (req.body === undefined || req.body === null) {
        if (options.required) throw new ValidationFailed(`Parameter '${param.Name}' is required`, [{ instancePath: param.Name, schemaPath: '#/required', keyword: 'required', params: { missingParameter: param.Name } }]);
        return null;
      }
      const Dto = param.RuntimeType as new (data: unknown) => object;
      const dto = new Dto(req.body);
      try {
        v.validate(dto);
      } finally {
        for (const field of (param.Options as { sensitive?: string[] } | undefined)?.sensitive ?? []) delete (req.body as Record<string, unknown>)[field];
      }
      return dto;
    }
    case String(ParameterType.FromParams): {
      const value = (req.params as Record<string, string> | undefined)?.[name];
      if (param.Schema && value !== undefined) v.validate(param.Schema as object, value as unknown as object);
      return value;
    }
    case String(ParameterType.FromHeader): {
      const value = req.headers[(options.key ?? param.Name).toLowerCase()];
      if (param.Schema && value !== undefined) v.validate(param.Schema as object, value as unknown as object);
      return value;
    }
    case String(ParameterType.Req):
      return req;
    default: {
      const arg = AUTHN_ARGS.get(String(param.Type));
      if (!arg) throw new Error(`route-call: no stand-in for a ${String(param.Type)} argument`);
      Object.assign(arg, { Fresh: bindContainer(new FreshAuthentication(), container) });
      return (await arg.extract({ Payload: {} }, args, param, req, {} as express.Response, route)).Args;
    }
  }
}

async function handled(err: unknown, stage: ErrorStage, handlers: readonly IOnErrorDescriptor[], ctx: { req: Request; route: IRoute; controller: IController; container: IContainer }): Promise<unknown> {
  let current = err;
  for (const d of handlers) {
    if (d.Stages && !d.Stages.includes(stage)) continue;
    if (!d.On.some((t) => current instanceof t)) continue;
    const result = await d.Handler(current as Error, { ...ctx, res: {} as never, stage });
    if (result instanceof Response) return result;
    if (result instanceof Error) current = result;
  }
  throw current;
}

/** `req` with these route params. */
export const withParams = (req: Request, params: Record<string, string>): Request => Object.assign(req, { params: { ...(req.params as object | undefined), ...params } });

/**
 * Calls `method` of `controller` as its route does: the IP throttle gate, the arguments from `req` (a body DTO
 * validated, strict for authn.* schemas), then the action, an error of each going through the route's and the
 * controller's `@OnError` handlers. Policies and the other route middlewares do not run.
 */
export async function callRoute(controller: IController, method: string, req: Request, container?: IContainer): Promise<unknown> {
  const v = await validatorOf();
  const { route, descriptor } = routeOf(controller, method);
  const handlers = [...(route.ErrorHandlers ?? []), ...(descriptor.ErrorHandlers ?? [])];
  const ctx = { req, route, controller, container: container ?? (controller as unknown as { _container: IContainer })._container };
  try {
    for (const m of route.Middlewares ?? []) {
      if (m.Type !== AuthnIpThrottleMiddleware) continue;
      const gate = bindConfigurationContainer(new AuthnIpThrottleMiddleware(...(m.Options as ConstructorParameters<typeof AuthnIpThrottleMiddleware>)), fakeContainer({}));
      Object.assign(gate, { Container: ctx.container });
      const answer = await gate.onBefore({ req, res: req.res ?? ({ locals: {} } as unknown as express.Response), storage: req.storage, route, controller });
      if (answer) return answer;
    }
  } catch (err) {
    return handled(err, 'middleware', handlers, ctx);
  }
  // As @spinajs/http: of equal priority the last parameter first.
  const params = [...route.Parameters.values()].sort((a, b) => priorityOf(b) - priorityOf(a) || b.Index - a.Index);
  let args: unknown[];
  try {
    args = [];
    const names = paramNames((controller as unknown as Record<string, (...a: never[]) => unknown>)[method]);
    for (const p of params) args[p.Index] = await argOf(v, route, p, names[p.Index], req, args, ctx.container);
  } catch (err) {
    return handled(err, 'arguments', handlers, ctx);
  }
  try {
    return await (controller as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[method](...args);
  } catch (err) {
    return handled(err, 'action', handlers, ctx);
  }
}

/** What the error map of @spinajs/http answers the errors of this package's routes with. */
const STATUS = new Map<unknown, number>([
  [BadRequest, 400],
  [AuthenticationFailed, 401],
  [Forbidden, 403],
  [ResourceNotFound, 404],
  [ResourceDuplicated, 409],
]);

/**
 * callRoute(), with a thrown refusal (an error that carries an `error` code) read as its status and problem document, as
 * the client gets it. Any other error goes on.
 */
export async function answerRoute(...call: Parameters<typeof callRoute>): Promise<unknown> {
  try {
    return await callRoute(...call);
  } catch (err) {
    const status = STATUS.get((err as Error).constructor);
    if (!status || (err as { error?: unknown }).error === undefined) throw err;
    return { statusCode: status, responseData: toProblem(err as Error, status, { includeStack: false, includeFields: [], isProduction: true }) };
  }
}
