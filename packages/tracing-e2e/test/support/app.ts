import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import chai from 'chai';
import chaiHttp from 'chai-http';
import { Bootstrapper, DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { FrameworkConfiguration } from '@spinajs/configuration';
import { ArgInputFilter, BaseController, Controllers, DataTransformer, HttpServer, ServerMiddleware } from '@spinajs/http';
import { FILE_PROVIDER_INSTANCES, fsService } from '@spinajs/fs';
import type { fs } from '@spinajs/fs';
import { testHost } from '@spinajs/authz-testing';
import { AuthzFieldTransformer, AuthzInputFieldFilter, ExplainPolicy, PrincipalMiddleware } from '@spinajs/authz-http';

chai.use(chaiHttp);

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Loads every package's config defaults, as an app does; the result seeds testHost's in-memory configuration. */
class DefaultsConfiguration extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return {
      logger: {
        targets: [{ name: 'Empty', type: 'BlackHoleTarget' }],
        rules: [{ name: '*', level: 'trace', target: 'Empty' }],
      },
    };
  }
}

function plain(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plain);
  if (isRecord(value) && Object.getPrototypeOf(value) === Object.prototype) return Object.fromEntries(Object.keys(value).map((k) => [k, plain(value[k])]));
  return value;
}

export interface TestApp {
  readonly server: HttpServer;
  readonly port: number;
  request(): ChaiHttp.Agent;
}

let app: { server: HttpServer; controllers: Class<BaseController>[]; port: number; dir: string } | undefined;

/**
 * Boots an http server on a free port over testHost's in-memory configuration, seeded with the package defaults and
 * `config`. The controllers are registered for this app only. Pair with `stopApp()` in an `after` hook.
 */
export async function startApp(opts: { controllers?: Class<BaseController>[]; config?: Readonly<Record<string, unknown>> } = {}): Promise<TestApp> {
  if (app) throw new Error('startApp: an app is already running; call stopApp() first');

  for (const b of await DI.resolve(Array.ofType(Bootstrapper))) {
    await b.bootstrap();
  }

  const defaults = await DI.resolve(DefaultsConfiguration);
  const seeded = plain(defaults.RootConfig);
  if (!isRecord(seeded)) throw new Error('startApp: the package defaults did not load as an object');
  DI.uncache(DefaultsConfiguration);

  const cfg = await testHost.installHost();
  cfg.set([], seeded);
  cfg.set(['http', 'port'], 0);
  // The package defaults list the controller dirs of every installed package (users-http, authz-http-admin, …).
  cfg.set(['system', 'dirs', 'controllers'], []);
  // Installed packages' defaults declare list permissions (configuration:read, team:read, group:read, …), and boot
  // rule 12 refuses them on the kit's test-domain models: they route every permission and cannot plan lists.
  for (const [name, def] of Object.entries(cfg.get<Record<string, unknown>>(['authz', 'permissions']) ?? {})) {
    if (isRecord(def) && def.list === true) cfg.set(['authz', 'permissions', name, 'list'], false);
  }
  // One folder per run, so two runs on one machine never share the providers' files.
  const dir = mkdtempSync(join(tmpdir(), 'spinajs-tracing-e2e-'));
  try {
    cfg.set(['fs', 'providers'], [
      ...(cfg.get<unknown[]>(['fs', 'providers']) ?? []).filter((p) => !(isRecord(p) && p.name === '__fs_controller_cache__')),
      { service: 'fsNative', name: '__fs_controller_cache__', basePath: join(dir, 'cache') },
      { service: 'fsNative', name: 'tracing-e2e', basePath: join(dir, 'files') },
    ]);
    cfg.set(['fs', 'defaultProvider'], 'tracing-e2e');
    for (const [path, value] of Object.entries(opts.config ?? {})) cfg.set(path.split('.'), value);

    const before = new Set(DI.getRegisteredTypes(BaseController) ?? []);
    const controllers = [...(opts.controllers ?? [])];
    for (const c of controllers) DI.register(c).as(BaseController);

    await DI.resolve(fsService);
    await DI.resolve(Controllers);
    const server = await DI.resolve(HttpServer);
    await server.start();

    const address = server.Server.address();
    if (address === null || typeof address === 'string') throw new Error('startApp: the http server is not listening on a TCP port');
    const port = address.port;
    // Also what http registered itself (the sources), so no controller outlives this app.
    app = { server, controllers: [...new Set(DI.getRegisteredTypes(BaseController) ?? [])].filter((t) => !before.has(t)), port, dir };
    return { server, port, request: () => chai.request(`http://127.0.0.1:${port}`) };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

/** Stops the server and removes what `startApp` added; never `DI.clearCache()`. */
export async function stopApp(): Promise<void> {
  if (!app) return;
  const { server, controllers, dir } = app;
  app = undefined;

  await server.stop();
  DI.uncache(HttpServer);
  DI.uncache(Controllers);
  for (const type of DI.getRegisteredTypes(BaseController) ?? []) DI.uncache(type);
  for (const c of controllers) DI.unregister(c);
  DI.uncache(BaseController);
  await DI.get(PrincipalMiddleware)?.dispose();
  // Middlewares keep what they resolved at boot (PrincipalMiddleware: the root AuthzService uninstallHost disposes).
  for (const type of DI.getRegisteredTypes(ServerMiddleware) ?? []) DI.uncache(type);
  DI.uncache(ServerMiddleware);
  // Root singletons that hold the AuthzDomains uninstallHost uncaches.
  DI.uncache(AuthzInputFieldFilter);
  DI.uncache(ArgInputFilter);
  DI.uncache(AuthzFieldTransformer);
  DI.uncache(DataTransformer);
  DI.uncache(ExplainPolicy);
  // fsTemp keeps a cleanup interval until disposed; left running it holds the process open after the run.
  for (const provider of DI.get<Map<string, fs>>(FILE_PROVIDER_INSTANCES)?.values() ?? []) await provider.dispose();
  DI.uncache(FILE_PROVIDER_INSTANCES);
  DI.uncache(fsService);
  await testHost.uninstallHost();
  rmSync(dir, { recursive: true, force: true });
}
