// A copy of authz-http's test/support/app.ts (its test support is not exported).
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import chai from 'chai';
import chaiHttp from 'chai-http';
import { Bootstrapper, DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { FrameworkConfiguration } from '@spinajs/configuration';
import { BaseController, Controllers, HttpServer } from '@spinajs/http';
import { fsService } from '@spinajs/fs';
import { testHost } from '@spinajs/authz-testing';
import { finishContractTesting, installContractTesting, manifestOfFragments } from '@spinajs/testing';
import type { ContractTestingHandle } from '@spinajs/testing';

import '@spinajs/authz-http';
import '@spinajs/authz-http/authn';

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
  request(): ChaiHttp.Agent;
}

const FRAGMENT = fileURLToPath(new URL('../../lib/manifest.fragment.json', import.meta.url));

let contract: ContractTestingHandle | undefined;

let running: HttpServer | undefined;

/**
 * Boots an http server on a free port over testHost's in-memory configuration (so `hostHarness`
 * can share it), seeded with the package defaults and `config`. The controllers are registered for
 * this app only. Pair with `stopApp()` in an `after` hook.
 */
export async function startApp(opts: { controllers?: Class<BaseController>[]; config?: Readonly<Record<string, unknown>> } = {}): Promise<TestApp> {
  if (running) throw new Error('startApp: an app is already running; call stopApp() first');

  // First: stopApp() takes back all that root gets from here on.
  const cfg = await testHost.installHost();

  for (const b of (await DI.resolve(Array.ofType(Bootstrapper))) as Bootstrapper[]) {
    await b.bootstrap();
  }

  const defaults = (await DI.resolve(DefaultsConfiguration)) as DefaultsConfiguration;
  cfg.set([], plain(defaults.RootConfig));
  cfg.set(['http', 'port'], 0);
  contract = await installContractTesting({ manifest: await manifestOfFragments([FRAGMENT]) });
  contract.register(DI.RootContainer);
  contract.enable(cfg);
  // The package defaults list the controller dirs of every installed package (users-http, authz-http-admin, …).
  cfg.set(['system', 'dirs', 'controllers'], []);
  cfg.set(['fs', 'providers'], [...(cfg.get<unknown[]>(['fs', 'providers']) ?? []).filter((p) => (p as { name?: string }).name !== '__fs_controller_cache__'), { service: 'fsNative', name: '__fs_controller_cache__', basePath: join(tmpdir(), 'spinajs-authz-http-admin-test-cache') }, { service: 'fsNative', name: 'authz-http-admin-test', basePath: join(tmpdir(), 'spinajs-authz-http-admin-test') }]);
  cfg.set(['fs', 'defaultProvider'], 'authz-http-admin-test');
  for (const [path, value] of Object.entries(opts.config ?? {})) cfg.set(path.split('.'), value);

  for (const c of opts.controllers ?? []) DI.register(c).as(BaseController);

  await DI.resolve(fsService);
  await DI.resolve(Controllers);
  const server = (await DI.resolve(HttpServer)) as HttpServer;
  await server.start();

  const port = (server.Server.address() as AddressInfo).port;
  running = server;
  return { server, request: () => chai.request(`http://127.0.0.1:${port}`) };
}

/** Stops the server and removes what `startApp` added. */
async function teardown(): Promise<void> {
  if (!running) return;
  const server = running;
  running = undefined;

  await server.stop();
  await testHost.uninstallHost();
}

/** Stops the app; a failing teardown step still reports the contract violations. */
export async function stopApp(): Promise<void> {
  const finished = contract;
  contract = undefined;
  await finishContractTesting(teardown, finished);
}
