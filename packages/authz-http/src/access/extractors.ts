import { InvalidArgument } from '@spinajs/exceptions';
import type { Class } from '@spinajs/di';
import { getOwnPath } from '@spinajs/util';
import type { ResourceType } from '@spinajs/authz';
import type { Request } from '@spinajs/http';
import type { ModelBase } from '@spinajs/orm';

import type { ExtractorInfo, ResourceExtractor } from '../api.js';

/** What a `fromModel` extractor returns: a model with only its primary key set. AccessPolicy checks its ref, never the instance. */
export class UnloadedModel {
  constructor(public readonly instance: ModelBase) {}
}

// A new function: the caller's own keeps no trace of the info.
function described(info: ExtractorInfo, fn: ResourceExtractor): ResourceExtractor {
  return Object.assign((req: Request) => fn(req), { info: Object.freeze(info) });
}

/** Marks the resource type a custom extractor yields, so boot checks and swagger can read it. */
export function typedExtractor(type: ResourceType, fn: ResourceExtractor): ResourceExtractor {
  return described({ type }, fn);
}

function idOf(value: unknown, where: string): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string' && value.length > 0) return value;
  throw new InvalidArgument(`${where} is required to identify the resource`, where);
}

/**
 * `{ type, id }` from a url parameter. `by` names the field of the resource the value identifies
 * (e.g. `Uuid` for users); refs carry that value as their id, so it is documentation for swagger.
 */
export function fromParam(param: string, type: ResourceType, opts?: { by?: string }): ResourceExtractor {
  return described({ type, from: 'param', name: param, ...(opts?.by !== undefined ? { by: opts.by } : {}) }, (req: Request) => ({ type, id: idOf(req.params?.[param], `url parameter ${param}`) }));
}

/** `{ type, id }` from a dotted path of the request body. */
export function fromBody(path: string, type: ResourceType): ResourceExtractor {
  return described({ type, from: 'body', name: path }, (req: Request) => ({ type, id: idOf(getOwnPath(req.body, path), `body.${path}`) }));
}

/** `{ type, id }` from a query parameter. */
export function fromQuery(param: string, type: ResourceType): ResourceExtractor {
  return described({ type, from: 'query', name: param }, (req: Request) => ({ type, id: idOf(req.query?.[param], `query parameter ${param}`) }));
}

/**
 * An unloaded instance of `model` holding the url parameter as its primary key. AccessPolicy asks the
 * domain's adapter for its ref (the type `@AccessResource` declares) and checks that ref, never the
 * instance (design §11.2, §12.3).
 */
export function fromModel(model: Class<ModelBase>, param: string): ResourceExtractor {
  return described({ from: 'model', name: param, model }, (req: Request) => {
    const instance = new (model as unknown as new () => ModelBase)();
    instance.PrimaryKeyValue = idOf(req.params?.[param], `url parameter ${param}`);
    return new UnloadedModel(instance);
  });
}
