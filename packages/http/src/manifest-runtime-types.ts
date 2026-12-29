import { DateTime } from 'luxon';
import type { IContainer } from '@spinajs/di';
import { effectiveManifestOf, type EffectiveManifest } from '@spinajs/configuration';
import { InvalidOperation } from '@spinajs/exceptions';
import type { Log } from '@spinajs/log';
import { resolveTypeRef, type Manifest, type ParamEntry } from '@spinajs/manifest';
import { routeParamSchemaFor } from './decorators.js';
import type { IRoute, IRouteParameter } from './interfaces.js';
import { describes, routeEntryOf, type LineageClass } from './route-args/manifest-schema.js';

type Routes = Map<string | symbol, IRoute>;

export interface ManifestRuntimeTypesOptions {
  container: IContainer;
  controller: string;
  /** The controller's class and its bases, its own first: a route may be inherited. */
  lineage: readonly LineageClass[];
  routes: Routes;
  /** Read only with a manifest and for a route with arguments: a `@BasePath({ config })` controller reads its configuration. */
  mountPath: () => string;
  log: Log;
}

/** The compiler's `x-spinajs-type`, set only for luxon's `DateTime` (`compiler/src/schema/wellknown.ts`). */
function namesDateTime(declared: ParamEntry, manifest: Manifest): boolean {
  const id = declared.runtimeType.schema;
  const schema = id === undefined ? undefined : manifest.schemas[id];
  return typeof schema === 'object' && schema !== null && 'x-spinajs-type' in schema && schema['x-spinajs-type'] === 'DateTime';
}

async function typeOf(param: IRouteParameter, declared: ParamEntry | undefined, effective: EffectiveManifest): Promise<unknown> {
  if (!declared?.runtimeType.ref) {
    const problem = declared?.runtimeType.refProblem;
    throw new InvalidOperation(problem ? `${problem}, so the manifest cannot name it; name the class on the argument with @Type()` : 'the manifest records no runtime type for it, run spinajs build');
  }
  if (!describes(declared, param)) {
    throw new InvalidOperation('the manifest describes another argument at this position, run spinajs build');
  }
  return resolveTypeRef(declared.runtimeType.ref, effective.manifest!);
}

/** `param` with what the manifest says of it: its runtime type when the build recorded none, and `Required`. */
async function describedParameter(param: IRouteParameter, declared: ParamEntry | undefined, route: IRoute, effective: EffectiveManifest, { controller, log }: ManifestRuntimeTypesOptions): Promise<IRouteParameter> {
  const known = declared !== undefined && describes(declared, param);
  const marked = known ? { ...param, Required: declared.required } : param;

  // Under strictNullChecks TypeScript records `Object` for `DateTime | undefined`; the manifest still names the type.
  // Only an optional argument: `DateTime | null` is `Object` too, but required and with the same schema, and its
  // `null` must still reach the action instead of an invalid DateTime.
  if (known && param.RuntimeType === Object && declared.required === false && namesDateTime(declared, effective.manifest!)) {
    return { ...marked, RuntimeType: DateTime, RouteParamSchema: routeParamSchemaFor(DateTime) };
  }
  if (param.RuntimeType !== undefined) return marked;

  try {
    const RuntimeType = await typeOf(param, declared, effective);
    return { ...marked, RuntimeType, RouteParamSchema: routeParamSchemaFor(RuntimeType) };
  } catch (err) {
    const problem = `argument ${declared?.name ?? `#${param.Index}`} of ${controller}::${String(route.Method)} has no runtime type: ${(err as Error).message}`;
    if (effective.settings.mode === 'require') {
      throw new InvalidOperation(problem);
    }
    log.error(problem);
    return marked;
  }
}

function reportUntyped(route: IRoute, { controller, log }: ManifestRuntimeTypesOptions): void {
  for (const param of route.Parameters.values()) {
    if (param.RuntimeType === undefined) {
      log.error(`argument #${param.Index} of ${controller}::${String(route.Method)} has no runtime type: the build emits no decorator metadata and no manifest answers for it, requests that read it will fail. Set system.manifest.mode and run spinajs build, or enable emitDecoratorMetadata`);
    }
  }
}

/**
 * A build without decorator metadata leaves `RuntimeType` undefined; the manifest names each argument's type
 * ( `TypeRef.ref` ) and whether it is required ( `IRouteParameter.Required` ). The class descriptor is shared by every
 * boot in the process and by subclasses, so a route with arguments gets a copy: the rest of the boot and the requests
 * read the map this returns. Without a manifest that is `routes` itself, and each untyped argument is logged as an error.
 * An argument the manifest cannot type fails the boot in `require` and stays untyped, with a logged error, otherwise.
 * An optional `Object` argument the manifest names luxon's `DateTime` gets `DateTime`, so `DateTimeHydrator` reads it;
 * any other `Object` argument is left as it is.
 */
export async function routesWithRuntimeTypes(options: ManifestRuntimeTypesOptions): Promise<Routes> {
  const effective = effectiveManifestOf(options.container);
  if (!effective?.manifest) {
    for (const route of options.routes.values()) reportUntyped(route, options);
    return options.routes;
  }

  let mountPath: string | undefined;
  const described: Routes = new Map(options.routes);
  for (const [member, route] of options.routes) {
    if (route.Parameters.size === 0) continue;
    mountPath ??= options.mountPath();
    const entry = routeEntryOf(effective.manifest, options.lineage, route, mountPath);
    const parameters: IRoute['Parameters'] = new Map();
    for (const [index, param] of route.Parameters) {
      const declared = entry?.params.find((p) => p.index === param.Index);
      parameters.set(index, await describedParameter(param, declared, route, effective, options));
    }
    described.set(member, { ...route, Parameters: parameters });
  }
  return described;
}
