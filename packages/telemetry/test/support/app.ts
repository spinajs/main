import type { AddressInfo } from 'node:net';

import chai from 'chai';
import chaiHttp from 'chai-http';
import { Bootstrapper, DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { BaseController, Controllers, HttpServer, ServerMiddleware } from '@spinajs/http';
import { FsBootstrapper, fsService } from '@spinajs/fs';
import { AuthzContributor } from '@spinajs/authz';
import { PrincipalMiddleware } from '@spinajs/authz-http';
import { ConfigRoleStore, MemoryAssignmentStore, RbacContributor, RbacModel } from '@spinajs/authz-rbac';
import type { Assignment } from '@spinajs/authz-rbac';
import { bindConfiguration, testHost } from '@spinajs/authz-testing';
import { Configuration } from '@spinajs/configuration';

import '@spinajs/authz-http/authn';

import { TelemetryTestConfiguration } from '../common.js';

chai.use(chaiHttp);

export interface TestApp {
  readonly server: HttpServer;
  readonly controllers: Controllers;
  request(): ChaiHttp.Agent;
}

let running: { server: HttpServer; before: Set<unknown> } | undefined;

// The responses register this map when http and authz-http load; a suite's DI.clearCache() drops it,
// and every mapped error (401, 403, 400) then renders as a 500.
const ERROR_MAP = DI.get<Map<string, Class<unknown>>>('__http_error_map__');

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

// Plain objects and arrays are copied; functions (middlewares) and class instances are kept.
function plain(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plain);
  if (isRecord(value) && Object.getPrototypeOf(value) === Object.prototype) return Object.fromEntries(Object.keys(value).map((k) => [k, plain(value[k])]));
  return value;
}

// No source: the manifest source would register its decision in the root container, which a suite registers itself.
class TelemetrySchemaCheckedConfiguration extends TelemetryTestConfiguration {
  protected loadSources(): void {
    this.Sources = [];
  }
}

// testHost's in-memory configuration applies no schema defaults: it is seeded with the values the schemas default.
async function schemaCheckedConfig(): Promise<Record<string, unknown>> {
  const child = DI.RootContainer.child();
  try {
    child.register(TelemetrySchemaCheckedConfiguration).as(Configuration);
    const checked = await child.resolve(Configuration);
    return plain(checked.RootConfig) as Record<string, unknown>;
  } finally {
    await child.dispose();
  }
}

/**
 * Boots an http server on a free port over testHost's in-memory configuration (so `hostHarness` can
 * share it), seeded with the telemetry test configuration and `config` (dotted path to value). The
 * controller dirs stay those of `testConfig()`: the file scan is memoized per process, so every suite
 * must scan the same dirs. `rbac` registers in root the RBAC model over `authz.rbac.roles` and
 * `assignments` (none by default), so without them only the config's `serviceRoles` and `anonymousRoles`
 * grant anything.
 * Pair with `stopApp()` in an `after` hook.
 */
export async function startApp(opts: { controllers?: Class<BaseController>[]; config?: Readonly<Record<string, unknown>>; rbac?: boolean; assignments?: Assignment[] } = {}): Promise<TestApp> {
  if (running) throw new Error('startApp: an app is already running; call stopApp() first');

  const errorMap = DI.get<Map<string, Class<unknown>>>('__http_error_map__');
  for (const [name, type] of ERROR_MAP ?? []) if (!errorMap?.has(name)) DI.register(type).asMapValue('__http_error_map__', name);
  const cfg = await testHost.installHost();
  cfg.set([], await schemaCheckedConfig());
  cfg.set(['http', 'port'], 0);
  for (const [path, value] of Object.entries(opts.config ?? {})) cfg.set(path.split('.'), value);
  if (opts.rbac) {
    // uninstallHost removes both registrations.
    const model = new RbacModel({ roles: bindConfiguration(new ConfigRoleStore(), DI.RootContainer), assignments: new MemoryAssignmentStore(opts.assignments ?? []) });
    testHost.activate(DI.RootContainer, 'root', model);
    testHost.registerInRoot(AuthzContributor, testHost.instance(new RbacContributor(model)));
  }

  DI.resolve(FsBootstrapper).bootstrap();
  await DI.resolve(fsService);
  for (const b of (await DI.resolve(Array.ofType(Bootstrapper))) as Bootstrapper[]) {
    await b.bootstrap();
  }

  const before = new Set(DI.getRegisteredTypes(BaseController) ?? []);
  for (const c of opts.controllers ?? []) DI.register(c).as(BaseController);

  const controllers = (await DI.resolve(Controllers)) as Controllers;
  const server = (await DI.resolve(HttpServer)) as HttpServer;
  await server.start();

  running = { server, before };
  const port = (server.Server.address() as AddressInfo).port;
  return { server, controllers, request: () => chai.request(`http://127.0.0.1:${port}`) };
}

/** Stops the server and removes what `startApp` added; never `DI.clearCache()`. */
export async function stopApp(): Promise<void> {
  if (!running) return;
  const { server, before } = running;
  running = undefined;
  // Also what http and the tests registered since boot, so no controller outlives this app.
  const added = [...new Set(DI.getRegisteredTypes(BaseController) ?? [])].filter((t) => !before.has(t)) as Class<BaseController>[];

  await server.stop();
  DI.uncache(HttpServer);
  DI.uncache(Controllers);
  for (const type of DI.getRegisteredTypes(BaseController) ?? []) DI.uncache(type as Class<BaseController>);
  for (const c of added) {
    // Controllers.add registers a type a second time.
    for (let i = 0; i < 3 && (DI.getRegisteredTypes(BaseController) ?? []).includes(c); i++) DI.unregister(c);
  }
  DI.uncache(BaseController);
  await DI.get(PrincipalMiddleware)?.dispose();
  for (const type of DI.getRegisteredTypes(ServerMiddleware) ?? []) DI.uncache(type as Class<ServerMiddleware>);
  DI.uncache(ServerMiddleware);
  await testHost.uninstallHost();
}
