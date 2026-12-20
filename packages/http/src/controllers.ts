import Express from 'express';

import { AsyncService, IContainer, Autoinject, ClassInfo, Container, Class } from '@spinajs/di';
import { Logger, Log } from '@spinajs/log';
import { HttpServer } from './server.js';
import { uniqueBy } from '@spinajs/util';
import { Configuration, checkPendingProperties, effectiveManifestOf } from '@spinajs/configuration';
import { parseFnParamNames, isOnDiskSource } from './cache-helpers.js';
import { ControllerMetadataProvider, NoControllerMetadata, metadataProviderFor } from './controller-metadata.js';
import { ManifestControllerMetadata } from './manifest-controller-metadata.js';
import { BaseController } from './base-controller.js';
import { ControllerSource } from './controller-sources.js';
import { ControllerRegistrationException, RouteRegistrationException } from './exceptions.js';
import { RouteIndex } from './route-index.js';
import { CONTROLLED_DESCRIPTOR_SYMBOL } from './decorators.js';
import type { IControllerDescriptor } from './interfaces.js';

export class Controllers extends AsyncService {
  /**
   * Merged, deduped controller list from all registered
   * {@link ControllerSource} services (no instances until `resolve()` patches
   * them in). Kept as a public accessor for API compatibility — http-swagger
   * and app code read it to enumerate controllers.
   */
  public get Controllers(): Promise<Array<ClassInfo<BaseController>>> {
    return (this._listed ??= this.listControllers());
  }

  private _listed?: Promise<Array<ClassInfo<BaseController>>>;

  @Logger('http')
  protected Log!: Log;

  @Autoinject(Container)
  protected Container!: IContainer;

  @Autoinject(Configuration)
  protected Config!: Configuration;

  @Autoinject()
  protected Server!: HttpServer;

  // Optional: a Controllers built with `new` (a unit test) has no container to inject it.
  @Autoinject(RouteIndex)
  protected Routes?: RouteIndex;

  /**
   * Single Express router that all controllers' routers are mounted onto.
   * It occupies one fixed position in the parent Express stack, so
   * dynamically-added controllers (via {@link add}) land at the right place
   * automatically — Express evaluates sub-router stacks lazily on each
   * request. The 404 and the global error answer, HttpServer's tail, live AFTER this
   * router.
   */
  protected ControllersRouter!: Express.Router;

  /**
   * Tracks which controller types have already been route-registered so
   * {@link add} is idempotent.
   */
  protected RegisteredTypes: Set<Class<BaseController>> = new Set();

  // One answer per type and boot: the list, resolve() and add() all ask, and a condition may resolve services.
  private mountDecisions = new Map<Class<BaseController>, Promise<boolean>>();

  /** What the `@MountWhen` condition of the type, inherited or its own, decides; `true` without one. */
  protected isMounted(type: Class<BaseController>): Promise<boolean> {
    let decision = this.mountDecisions.get(type);
    if (!decision) {
      decision = this.askMountCondition(type);
      this.mountDecisions.set(type, decision);
    }
    return decision;
  }

  private async askMountCondition(type: Class<BaseController>): Promise<boolean> {
    const condition = (Reflect.getMetadata(CONTROLLED_DESCRIPTOR_SYMBOL, type.prototype) as IControllerDescriptor | undefined)?.MountWhen;
    if (!condition) {
      return true;
    }

    const mounted: unknown = await condition(this.Container, this.Config);
    if (typeof mounted !== 'boolean') {
      throw new ControllerRegistrationException(`@MountWhen of controller ${type.name} must return a boolean, got ${typeof mounted}`);
    }

    if (!mounted) {
      this.Log.info({ controller: type.name }, 'Controller ${controller} is not mounted: its @MountWhen condition returned false');
    }
    return mounted;
  }

  /**
   * Resolves all registered controller discovery services. Override point
   * for tests and for apps that want full control over discovery.
   */
  protected async getSources(): Promise<ControllerSource[]> {
    return (await this.Container.resolve(Array.ofType(ControllerSource))) as ControllerSource[];
  }

  protected async getMetadataProviders(): Promise<ControllerMetadataProvider[]> {
    return await this.Container.resolve(Array.ofType(ControllerMetadataProvider));
  }

  /** In require mode the manifest is the only acceptable answer for a controller loaded from a file. */
  protected async metadataProviderFor(controller: ClassInfo<BaseController>): Promise<ControllerMetadataProvider> {
    const provider = metadataProviderFor(await this.getMetadataProviders(), controller);
    if (!provider) {
      throw new NoControllerMetadata(`No controller metadata provider supports ${controller.name} ( ${controller.file} )`);
    }

    if (!(provider instanceof ManifestControllerMetadata) && isOnDiskSource(controller.file) && effectiveManifestOf(this.Container)?.settings.mode === 'require') {
      throw new NoControllerMetadata(`${controller.name} ( ${controller.file} ) is not in the manifest and system.manifest.mode is 'require': rebuild the manifest ( spinajs build ), or use mode 'prefer'`);
    }

    return provider;
  }

  /**
   * Gathers controllers from every source and dedupes them: for the same
   * type an entry with a real on-disk file wins over a `<di>` / `<dynamic>`
   * sentinel (the file path feeds the TypeScript cache provider).
   */
  protected async listControllers(): Promise<Array<ClassInfo<BaseController>>> {
    const sources = await this.getSources();
    const lists = await Promise.all(sources.map((s) => s.getControllers()));

    const byType = new Map<Class<BaseController>, ClassInfo<BaseController>>();
    const untyped: Array<ClassInfo<BaseController>> = [];

    for (const ci of lists.flat()) {
      if (!ci.type) {
        untyped.push(ci);
        continue;
      }

      const existing = byType.get(ci.type as Class<BaseController>);
      if (!existing || (!isOnDiskSource(existing.file) && isOnDiskSource(ci.file))) {
        byType.set(ci.type as Class<BaseController>, ci);
      }
    }

    const typed = [...byType.values()];
    const mounted = new Set<ClassInfo<BaseController>>();
    await Promise.all(
      typed.map(async (ci) => {
        if (await this.isMounted(ci.type as Class<BaseController>)) mounted.add(ci);
      }),
    );

    return [...typed.filter((ci) => mounted.has(ci)), ...untyped];
  }

  /**
   * Dynamically register a controller after startup. Equivalent to having
   * declared it via @Injectable / file-scan / bootstrapper registration
   * before `resolve()` ran, but usable at any point.
   *
   * Registers the type as BaseController (idempotent), resolves the
   * singleton instance, runs the per-controller cache + descriptor setup,
   * and mounts the controller's Router on the shared ControllersRouter.
   *
   * No Express stack mutation needed: the shared router was mounted once
   * during resolve() and lives at a fixed slot; the new controller's router
   * just becomes another entry in the shared router's internal stack.
   */
  public async add(type: Class<BaseController>): Promise<void> {
    if (this.RegisteredTypes.has(type)) {
      this.Log.trace({ controller: type.name }, 'Controller ${controller} already registered, skipping');
      return;
    }

    if (!(await this.isMounted(type))) {
      return;
    }

    this.Container.register(type as any).as(BaseController);

    try {
      const instance = (await this.Container.resolve(type)) as BaseController;

      const ci = new ClassInfo<BaseController>();
      ci.name = type.name;
      ci.type = type;
      ci.instance = instance;
      // Source file was captured at decoration time by the route decorators.
      // Sentinel only if nothing was captured (no route decorators ran).
      ci.file = instance.Descriptor?.SourceFile ?? '<dynamic>';

      await this.register(ci);
    } catch (err) {
      // Roll back so the broken type is not silently mounted by a later
      // Array.ofType(BaseController) resolve, and so a fixed retry can
      // register cleanly.
      this.Container.unregister(type);
      this.Container.uncache(BaseController);
      throw err;
    }
  }

  public async register(controller: ClassInfo<BaseController>) {
    this.Log.trace({ controller: controller.name }, 'Loading controller: ${controller}');

    if (controller.type && this.RegisteredTypes.has(controller.type)) {
      this.Log.trace({ controller: controller.name }, 'Controller ${controller} already registered, skipping');
      return;
    }

    if (!controller.instance) {
      throw new ControllerRegistrationException(
        `Controller ${controller.name} in file ${controller.file} is not resolved. Make sure it is decorated with @injectable and has a public constructor without required parameters`,
      );
    }

    if (!controller.instance.Descriptor) {
      this.Log.warn({ controller: controller.name, file: controller.file }, 'Controller ${controller} in file ${file} dont have descriptor or routes defined');
    } else {
      const provider = await this.metadataProviderFor(controller);
      for (const [name, route] of controller.instance.Routes ?? controller.instance.Descriptor.Routes) {
        let member = await provider.parameters(controller, name as string);

        if (member.length === 0) {
          const action = (controller.instance as any)[name as string];
          if (typeof action !== 'function') {
            throw new RouteRegistrationException(`Controller ${controller.name} does not have member ${String(name)} for route ${route.Path}`);
          }

          // No source to read ( a DI-registered controller ), or a route inherited from a base class: the parsed entry
          // holds only THIS class's own members. Read the runtime function.
          member = parseFnParamNames(action);
        }

        for (const [index, rParam] of route.Parameters) {
          const pName = member[index];
          if (pName) {
            rParam.Name = pName;
          }
        }
      }

      if (!controller.instance.Router) {
        throw new ControllerRegistrationException(
          `Controller ${controller.name} in file ${controller.file} has no router instance. Check if it extends BaseController and super.resolve() is called in resolve method`,
        );
      }

      this.ControllersRouter.use(controller.instance.Router);
      this.Routes?.mounted();
      if (controller.type) {
        this.RegisteredTypes.add(controller.type);
      }
    }
  }

  public async resolve(): Promise<void> {
    await super.resolve();

    // Shared sub-router. All controller routers mount onto this one; this
    // one mounts onto Express exactly once. Dynamic adds land here too,
    // which is how `add()` avoids the old Express-stack juggling.
    this.ControllersRouter = Express.Router();
    this.Routes?.mount(this.ControllersRouter);

    // Discovery is delegated to ControllerSource services (filesystem scan,
    // DI registry, custom app sources). All lists are merged and deduped in
    // listControllers(); each discovered type is registered as
    // `BaseController` below, then resolving `Array.ofType(BaseController)`
    // instantiates everything in a single pass with class-identity dedupe
    // (multiple `as(BaseController)` calls for the same type resolve to one
    // singleton).
    const listed = await this.Controllers;
    // Sources have imported the controller files by now, and nothing has resolved one yet.
    checkPendingProperties(this.Container);

    // Remember the original file path per type so the second loop can preserve
    // it. Without this every controller would end up tagged `<di>`, breaking
    // CacheControllerMetadata, which parses the real on-disk source file.
    const fileByType = new Map<Class<BaseController>, ClassInfo<BaseController>>();

    for (const ci of uniqueBy(listed, (c) => c.name)) {
      if (!ci.type) {
        this.Log.warn({ controller: ci.name, file: ci.file }, 'Controller ${controller} in file ${file} has no type. Make sure it is decorated with @injectable and has a public constructor without required parameters');
        continue;
      }

      fileByType.set(ci.type as Class<BaseController>, ci);
      this.Container.register(ci.type).as(BaseController);
      this.Log.trace({ controller: ci.name, file: ci.file }, 'Controller ${controller} from ${file} registered as BaseController');
    }

    // A controller a bootstrapper registered as BaseController itself is created here even when its condition is false; it is only left unmounted.
    const resolved = (await this.Container.resolve(Array.ofType(BaseController))) as BaseController[];
    const instances: BaseController[] = [];
    for (const instance of resolved) {
      if (await this.isMounted(instance.constructor as Class<BaseController>)) {
        instances.push(instance);
      }
    }

    // Report on scanned controllers that someone else derives from. Both
    // outcomes are otherwise invisible: an override leaves no trace at all, and
    // an accidental shadow leaves two controllers answering the same paths.
    const mounted = new Set(instances.map((i) => i.constructor as Class<BaseController>));

    for (const [type, ci] of fileByType) {
      // Something that mounted derives from this scanned controller. Keying off
      // the descendant rather than off `mounted` is what lets both cases be
      // seen — in the not-registered case the scanned type mounts too.
      const descendant = instances.find((i) => i.constructor !== type && i instanceof type);

      if (!descendant) {
        continue;
      }

      if (!mounted.has(type)) {
        // Scanned, yet absent from the collection — DI chained its registration
        // to the subclass. Say so rather than dropping it silently.
        this.Log.info({ controller: ci.name, override: descendant.constructor.name }, 'Controller ${controller} overridden by ${override}');
      } else {
        // Subclassed but never registered as an override, so BOTH mounted and
        // Express route order picks the winner. Warn rather than throw, since
        // legitimate shared bases exist.
        this.Log.warn(
          { controller: ci.name, subclass: descendant.constructor.name },
          'Controller ${subclass} extends ${controller} but was not registered as an override. Call DI.register(${subclass}).as(${controller}) to replace it, otherwise both mount and route order decides which one answers.',
        );
      }
    }

    for (const instance of instances) {
      const type = instance.constructor as Class<BaseController>;
      const originalCi = fileByType.get(type);
      const ci =
        originalCi ??
        Object.assign(new ClassInfo<BaseController>(), {
          name: type.name,
          type,
          instance,
          // For DI-registered controllers without a file scan entry, fall back
          // to the source file captured at decoration time by `Controller()`.
          // Only sentinel '<di>' if nothing was captured (abstract base, or no
          // route decorators ran).
          file: instance.Descriptor?.SourceFile ?? '<di>',
        } as Partial<ClassInfo<BaseController>>);
      // The file-scanned entry has no instance (List, not Resolve) — patch it.
      if (!ci.instance) ci.instance = instance;
      await this.register(ci);
    }

    // Mount the shared controllers router on the Express app ONCE. From here
    // on, anything added via `this.ControllersRouter.use(...)` (including
    // future `add()` calls) is picked up by Express automatically. The 404 and
    // the global error answer are the fixed tail HttpServer.start() mounts.
    this.Server.use(this.ControllersRouter);
  }
}
