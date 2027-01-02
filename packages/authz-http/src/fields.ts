import { Autoinject, Injectable, NewInstance } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { AuthzConfigError, AuthzDomains, DefaultAuthzDomains, authzStorage, compileFieldGlobs, filterObject, redact, rowFieldsOf, subtractFieldGlobs } from '@spinajs/authz';
import type { Decision } from '@spinajs/authz';
import { BadRequest } from '@spinajs/exceptions';
import { asPlainObject, isObjectLike, isPlainObject } from '@spinajs/util';
import { ArgInputFilter, DataTransformer, ExportResponse, RouteMiddleware, withProblemFields } from '@spinajs/http';
import type { IController, IMiddlewareContext, IReplyContext, IRoute, IRouteParameter, Request } from '@spinajs/http';
import type * as express from 'express';

import { routeAccess, routeDomain } from './access/descriptor.js';
import { domainConfig } from './domains.js';
import type { AuthzHttpRouteMark } from './storage.js';

const PRIMITIVES = new Set(['String', 'Number', 'BigInt', 'Boolean']);

/** Route args that carry what the caller writes; query, url, header and cookie args are not writes. */
export const BODY_ARGS: ReadonlySet<string> = new Set(['FromBody', 'BodyFieldRouteArgs', 'FromForm', 'FromFormField', 'FromCSV', 'FromJSONFile', 'FromXmlRouteArgs', 'AsDbModel']);

export interface DecisionFields {
  readonly read: readonly string[];
  readonly write: readonly string[];
  readonly writeMode: 'strip' | 'reject';
  readonly neverRead: readonly string[];
}

/**
 * The decision's field sets without the domain's `fields.neverRead`, and the domain's write mode
 * (design §11.3, B17). Without a decision (a route another policy group admitted) only
 * `neverRead` applies, in the route's domain. `authz` is the `authz` section its caller reads through @Config.
 */
export function decisionFields(authz: unknown, domains: AuthzDomains, decision: Decision | undefined, domain: string = decision?.domain ?? 'root'): DecisionFields {
  // Only the host's AuthzDomains tells a domain's config lineage, and its fields.neverRead must not be skipped.
  if (!(domains instanceof DefaultAuthzDomains)) throw new AuthzConfigError('field filtering needs the host AuthzDomains to read the domain fields config');
  const { neverRead, writeMode } = domainConfig(authz, domains, domain).fields;
  const without = (globs: readonly string[]) => (neverRead.length === 0 ? globs : subtractFieldGlobs(globs, neverRead));
  return { read: without(decision?.fields.read ?? ['*']), write: without(decision?.fields.write ?? ['*']), writeMode, neverRead };
}

/** Dotted leaf paths present in `before` (JSON-shaped) and missing from `after`; array elements share their array's path. */
function removedPaths(before: unknown, after: unknown, prefix = ''): string[] {
  const out: string[] = [];
  for (const key of Object.keys(before as object)) {
    const value = (before as Record<string, unknown>)[key];
    const path = Array.isArray(before) ? prefix : prefix === '' ? key : `${prefix}.${key}`;
    const kept = isObjectLike(after) && Object.hasOwn(after, key) ? after[key] : undefined;
    if (isObjectLike(value) && Object.keys(value).length > 0) out.push(...removedPaths(value, kept, path));
    else if (kept === undefined) out.push(path);
  }
  return [...new Set(out)];
}

function notWritable(fields: readonly string[]): BadRequest {
  return withProblemFields(new BadRequest(`fields not writable: ${fields.join(', ')}`), { error: 'fields_not_writable', fields });
}

/**
 * Strips, or in `reject` mode refuses with 400, the body input the route's decision does not let
 * the caller write (`decision.fields.write` minus `fields.neverRead`, design §11.3, B17). A named
 * primitive body field is checked by its name. A route another policy group admitted (no decision)
 * still loses `neverRead`; a route without `@Access`, or with `@UnfilteredInput`, is not filtered.
 */
@Injectable(ArgInputFilter)
export class AuthzInputFieldFilter extends ArgInputFilter {
  @Config('authz')
  protected Authz: unknown;

  @Autoinject(AuthzDomains)
  protected Domains: AuthzDomains;

  public filter(input: unknown, parameter: IRouteParameter): unknown {
    if (!BODY_ARGS.has(String(parameter.Type))) return input;
    const store = authzStorage().getStore();
    const mark = store?.AuthzHttpRoute as AuthzHttpRouteMark | undefined;
    const decision = store?.AuthzDecision;
    // Untouched: a route without @Access (login and password routes carry passwords), or one that opted out.
    if ((!mark && !decision) || mark?.unfilteredInput !== undefined) return input;

    const { write, writeMode } = decisionFields(this.Authz, this.Domains, decision, decision?.domain ?? mark?.domain);

    // A list holding anything but records is a field of the record, checked by the parameter name (a client
    // must not turn ['admin'] into a record list by adding {}). Objects and lists of records are records.
    const field = !isObjectLike(input) || PRIMITIVES.has((parameter.RuntimeType as { name?: string } | undefined)?.name ?? '') || (Array.isArray(input) && (input.length === 0 || input.some((v) => !isPlainObject(v))));
    if (field) {
      if (compileFieldGlobs(write).allows(parameter.Name)) return input;
      if (writeMode === 'reject') throw notWritable([parameter.Name]);
      return undefined;
    }

    const filtered = filterObject(write, input);
    const removed = removedPaths(JSON.parse(JSON.stringify(input)), filtered);
    if (removed.length === 0) return input;
    if (writeMode === 'reject') throw notWritable(removed);
    return filtered;
  }
}

/** Limits a record, or each record of a list, to what the decision lets the caller read. */
function readable(authz: unknown, domains: AuthzDomains, decision: Decision | undefined, domain: string | undefined): (data: unknown) => unknown {
  if (!decision && domain === undefined) return (data) => data;
  const { read, neverRead } = decisionFields(authz, domains, decision, decision?.domain ?? domain);
  // read is already without neverRead; a row's own set is not. Subtracting costs more than the filter, so a single row
  // without a set of its own, as an export has thousands of, skips it.
  return (data) => (isObjectLike(data) ? redact(data, { read, neverRead: Array.isArray(data) || rowFieldsOf(data) ? neverRead : [] }) : data);
}

/** `x-data-transform: authz-fields`: the response data limited to what the route's decision lets the caller read. */
@Injectable(DataTransformer)
export class AuthzFieldTransformer extends DataTransformer {
  /** Read by `@spinajs/cache-http`: a reply this transformer filtered belongs to the caller it was filtered for. */
  public static readonly PerPrincipalReply = true;

  @Config('authz')
  protected Authz: unknown;

  @Autoinject(AuthzDomains)
  protected Domains: AuthzDomains;

  public get Type(): string {
    return 'authz-fields';
  }

  public transform(data: unknown, request: express.Request): unknown {
    const storage = (request as Request).storage;
    return readable(this.Authz, this.Domains, storage?.AuthzDecision, (storage?.AuthzHttpRoute as AuthzHttpRouteMark | undefined)?.domain)(data);
  }
}

/** Added by `@Access(…, { fields: 'filter' })`: the response data, or each row of an export, limited to `decision.fields.read` (B17). */
@NewInstance()
export class AuthzFieldsMiddleware extends RouteMiddleware {
  /** Read by `@spinajs/cache-http`: a reply this middleware filtered belongs to the caller it was filtered for. */
  public static readonly PerPrincipalReply = true;

  @Config('authz')
  protected Authz: unknown;

  @Autoinject(AuthzDomains)
  protected Domains: AuthzDomains;

  public isEnabled(route: IRoute, controller: IController): boolean {
    const access = routeAccess(controller, route.Method);
    const fields = (access.route ?? access.controller)?.options.fields;
    return fields === 'filter' || fields === 'filter-rows';
  }

  // The action runs in an AsyncLocalStorage over req.storage, where authz-orm reads the flag.
  public async onBefore({ storage, route, controller }: IMiddlewareContext): Promise<void> {
    const access = routeAccess(controller!, route!.Method);
    if (storage && (access.route ?? access.controller)?.options.fields === 'filter-rows') storage.AuthzRowFields = true;
  }

  // Success replies only: an error reply carries no resource data. http runs onAfter in the action's AsyncLocalStorage
  // context, where the route's decision is.
  public async onAfter({ response, error, route, controller }: IReplyContext): Promise<void> {
    if (error !== undefined) return;
    const decision = authzStorage().getStore()?.AuthzDecision;
    const domain = (authzStorage().getStore()?.AuthzHttpRoute as AuthzHttpRouteMark | undefined)?.domain ?? routeDomain(routeAccess(controller!, route!.Method));
    const limit = readable(this.Authz, this.Domains, decision, domain);
    if (response instanceof ExportResponse) {
      response.mapRows((row) => asPlainObject(limit(row)) ?? {});
      return;
    }
    const data = response.data;
    response.data = Promise.all(Array.isArray(data) ? data : [data]).then((resolved) => limit(Array.isArray(data) ? resolved : resolved[0]));
  }
}
