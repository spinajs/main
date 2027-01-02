import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { AsyncService, Autoinject, Container, DI, LazyInject, Singleton, type IContainer } from '@spinajs/di';
import { UnexpectedServerError } from '@spinajs/exceptions';
import { Config, effectiveManifestOf, type EffectiveManifest, type ManifestSettings } from '@spinajs/configuration';
import { Controllers, PROBLEM_DETAILS_SCHEMA } from '@spinajs/http';
import { configuredMountPath, loadRuntimeManifest } from '@spinajs/manifest';
import { manifestToOpenApi, type OpenApiOptions } from '@spinajs/openapi';
import { Logger, Log } from '@spinajs/log';
import { TabularRenderer } from '@spinajs/templates';
import { SwaggerDocCache } from './swagger-cache.js';
import { OpenApiBuilder } from './openapi-builder.js';
import { withoutAccessDetails, type SwaggerAudience } from './audience.js';
import { ISwaggerConfig, IOpenApiDocument } from './interfaces.js';
import './schemas/http-swagger.configuration.js';

/** Drops build fingerprints (`x-spinajs-*`) that the CLI output keeps but a public document must not expose. */
function stripInternals<T>(node: T): T {
  if (Array.isArray(node)) {
    return node.map(stripInternals) as unknown as T;
  }
  if (node && typeof node === 'object') {
    return Object.fromEntries(
      Object.entries(node as Record<string, unknown>)
        .filter(([key]) => !key.startsWith('x-spinajs-'))
        .map(([key, value]) => [key, stripInternals(value)]),
    ) as T;
  }
  return node;
}

/**
 * Main Swagger/OpenAPI service.
 * Orchestrates building the OpenAPI spec from loaded controllers and their JSDoc documentation.
 */
@Singleton()
export class SwaggerService extends AsyncService {
  @Logger('http-swagger')
  protected Log!: Log;

  @LazyInject()
  protected ControllersService!: Controllers;

  @Autoinject()
  protected DocCache!: SwaggerDocCache;

  @Autoinject(TabularRenderer)
  protected Renderers!: TabularRenderer[];

  @Config('http.swagger')
  protected SwaggerConfig!: ISwaggerConfig;

  /**
   * The global route prefix the runtime prepends to every controller route
   * (see BaseController route registration). Documented paths must include it
   * or Swagger "Try it out" hits the wrong URL. It follows swagger.basePath,
   * the prefix a proxy adds and removes.
   */
  @Config('http.controllers.route.prefix')
  protected RoutePrefix!: string;

  /** Read only by an app built without the configuration source, which decides the switch otherwise. */
  @Config('system.manifest')
  protected ManifestConfig!: ManifestSettings;

  @Autoinject(Container)
  protected Container!: IContainer;

  private _spec: IOpenApiDocument | null = null;

  /**
   * In-flight build, shared so concurrent first requests don't each kick off a
   * full (expensive) rebuild. Cleared once the build settles.
   */
  private _buildPromise: Promise<IOpenApiDocument> | null = null;

  /** The anonymous copy and the full document it was made from; a new full document makes a new copy. */
  private anonymousSpec: { from: IOpenApiDocument; spec: IOpenApiDocument } | null = null;

  public get IsEnabled(): boolean {
    return this.SwaggerConfig.enabled;
  }

  public async resolve(): Promise<void> {
    await super.resolve();
  }

  /**
   * Drop the cached spec so the next getSpec() rebuilds it. Call after
   * registering controllers at runtime (Controllers.add) so they appear in
   * the documentation.
   */
  public invalidate(): void {
    this._spec = null;
    this._buildPromise = null;
    this.anonymousSpec = null;
  }

  public async getSpec(): Promise<IOpenApiDocument | null> {
    if (!this.IsEnabled) return null;
    if (this._spec) return this._spec;

    // Coalesce concurrent builds onto a single in-flight promise.
    if (!this._buildPromise) {
      this.Log.info('Building Swagger/OpenAPI documentation...');
      const build: Promise<IOpenApiDocument> = this.buildSpec()
        .then((spec) => {
          this.Log.info({ paths: Object.keys(spec.paths ?? {}).length }, 'Swagger documentation ready. ${paths} paths documented.');

          // A build superseded by invalidate() is stale: serve it to its waiters, never cache it.
          if (this._buildPromise === build) {
            this._spec = spec;
          } else if (this._spec === spec) {
            this._spec = null;
          }

          return spec;
        })
        .finally(() => {
          if (this._buildPromise === build) {
            this._buildPromise = null;
          }
        });
      this._buildPromise = build;
    }

    return this._buildPromise;
  }

  /**
   * The document `audience` may read. It goes through `getSpec()`, so an app's override of `getSpec()` or
   * `buildSpec()` is redacted for anonymous callers as well.
   */
  public async specFor(audience: SwaggerAudience): Promise<IOpenApiDocument | null> {
    const full = await this.getSpec();
    if (full === null || audience === 'signed-in') return full;
    if (this.anonymousSpec?.from === full) return this.anonymousSpec.spec;

    const spec = withoutAccessDetails(full);
    this.anonymousSpec = { from: full, spec };
    return spec;
  }

  /** A stale manifest is rejected by the hash check: 'prefer' then falls back to the JSDoc builder, 'require' throws. */
  protected effectiveManifest(): EffectiveManifest {
    return effectiveManifestOf(this.Container) ?? { settings: this.ManifestConfig, manifest: loadRuntimeManifest({ ...this.ManifestConfig, warn: (message) => this.Log.warn(message) }) };
  }

  /**
   * Rebuild the OpenAPI specification from current controllers.
   */
  public async buildSpec(): Promise<IOpenApiDocument> {
    const baseConfig = this.SwaggerConfig;

    // An empty basePath gives `//` here; both builders drop the extra outer slashes.
    const proxyPath = `/${configuredMountPath(baseConfig.basePath ?? '')}`;
    const config = { ...baseConfig, basePath: `${proxyPath}/${this.RoutePrefix}` };

    const { settings, manifest } = this.effectiveManifest();
    const { mode } = settings;
    if (manifest) {
      this.Log.info(`OpenAPI document built from the manifest (system.manifest.mode '${mode}').`);
      const spec = manifestToOpenApi(manifest, {
        title: config.title,
        version: config.version,
        servers: config.servers,
        securitySchemes: config.securitySchemes as OpenApiOptions['securitySchemes'],
        security: config.security,
        basePath: proxyPath,
        routePrefix: this.RoutePrefix,
        errorSchema: PROBLEM_DETAILS_SCHEMA,
        exportTypes: this.Renderers.map((renderer) => renderer.MediaType),
      });
      return stripInternals(spec) as IOpenApiDocument;
    }

    if (mode === 'prefer') {
      const reason = existsSync(resolve(settings.path)) ? 'stale or invalid' : 'missing';
      this.Log.info(`system.manifest.mode 'prefer': manifest ${settings.path} is ${reason}, OpenAPI document built by the JSDoc builder.`);
    } else {
      this.Log.info(`system.manifest.mode '${mode}': OpenAPI document built by the JSDoc builder.`);
    }

    const builder = await DI.resolve(OpenApiBuilder, [config]);
    // an async service reads as a promise until it is resolved
    const controllers = await (await this.ControllersService).Controllers;

    // Every controller is attempted before anything is thrown, so one run reports EVERY
    // offender. Aborting on the first one hides the rest: the builder already stops at a
    // controller's first bad method, and when these failures were only warned about, seven
    // log lines stood for thirteen broken arguments - and the twenty-one operations of the
    // controllers that failed silently vanished from a spec that still answered 200.
    const failures: { controller: string; error: string }[] = [];

    for (const controller of controllers) {
      try {
        const docCache = await this.DocCache.getCache(controller);
        builder.addController(controller, docCache);
      } catch (err) {
        failures.push({ controller: controller.name, error: (err as Error)?.message ?? String(err) });
      }
    }

    if (failures.length > 0) {
      // A controller that cannot be documented is a controller that is wrong - it is fixed,
      // not worked around. Omitting it would publish a spec that looks complete and is not,
      // which is precisely the failure this replaces.
      this.Log.error({ count: failures.length, failures }, 'Cannot build the OpenAPI spec: ${count} controller(s) could not be documented: ${failures}');
      throw new UnexpectedServerError(
        `Cannot build the OpenAPI spec: ${failures.length} controller(s) could not be documented.\n${failures.map((f) => `  - ${f.controller}: ${f.error}`).join('\n')}`,
      );
    }

    return builder.build();
  }
}
