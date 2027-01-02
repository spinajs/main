import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Class, IContainer } from '@spinajs/di';
import { fsService } from '@spinajs/fs';
import { BaseController, Controllers, HttpServer } from '@spinajs/http';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { OidcController } from '../../src/controllers/OidcController.js';
import { provide } from './oidc-app.js';

export const COOKIE_SECRET = randomBytes(24).toString('hex');

/** An in-memory session store, as a configuration names it. */
export const MEMORY_SESSIONS = { service: 'MemorySessionStore', allowMemoryStore: true, expiration: { service: 'SlidingCappedExpiration', ttl: 30, maxLifetime: 480 } };

export interface OidcServerOptions {
  /** Over the server's own configuration, one level deep below `http`. */
  readonly config: { readonly authn: Record<string, unknown>; readonly http?: Record<string, unknown>; readonly db?: unknown };
  /** In place of the registered services, as `provide()` takes them. */
  readonly services: readonly (readonly [type: Class<unknown>, value: unknown, name?: string])[];
  readonly controllers?: readonly Class<BaseController>[];
  /** Before a controller is built, for instance to create the tables. */
  readonly prepare?: (container: IContainer) => Promise<unknown>;
}

export interface OidcServer {
  readonly app: TestApp;
  readonly base: string;
  /** Follows no redirect; asks for JSON unless `headers` say otherwise. */
  request(path: string, init?: RequestInit & { cookies?: Readonly<Record<string, string>> }): Promise<Response>;
}

/** A directory of an installed package. `packageLibDir()` looks below the working directory, where a workspace has none. */
const libDirOf = (name: string, dir: string): string => fileURLToPath(new URL(dir, import.meta.resolve(name)));

async function listen(app: TestApp, prepare: OidcServerOptions['prepare']): Promise<string> {
  await prepare?.(app.container);
  await app.resolve(Controllers);
  const server = await app.resolve(HttpServer);
  await server.start();
  return `http://127.0.0.1:${(server.Server.address() as AddressInfo).port}`;
}

/** An app that serves the routes of this package and of `@spinajs/authn-http` over HTTP, in the root container: one at a time. Its `dispose()` stops the server. */
export async function oidcServer(o: OidcServerOptions): Promise<OidcServer> {
  const files = (name: string, basePath = join(tmpdir(), 'spinajs-authn-oidc', name)) => ({ service: 'fsNative', name, basePath });
  const app = await createTestApp({
    config: {
      ...o.config,
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
      http: { port: 0, cookie: { secret: COOKIE_SECRET }, middlewares: [], ...o.config.http },
      // authn-orm adds a store over the database to the process as soon as one suite imports it.
      throttle: { service: 'MemoryThrottleStore' },
      // The scan is cached for the process, so every server asks for the same directory.
      system: { dirs: { controllers: [libDirOf('@spinajs/authn-http', 'v3/controllers')] } },
      fs: { defaultProvider: 'files', providers: [files('files'), files('__fs_controller_cache__'), files('__fs_http_response_templates__', libDirOf('@spinajs/http', 'views/responses'))] },
    },
    resolve: [fsService],
    register: (c) => {
      for (const [type, value, name] of o.services) provide(c, type, value, name);
      for (const controller of [OidcController, ...(o.controllers ?? [])]) c.register(controller).as(BaseController);
    },
  });
  const base = await listen(app, o.prepare).catch(async (e: unknown) => {
    await app.dispose();
    throw e;
  });

  return {
    app,
    base,
    request: (path, { cookies = {}, headers, ...init } = {}) =>
      fetch(`${base}${path}`, {
        redirect: 'manual',
        ...init,
        headers: {
          accept: 'application/json',
          ...(headers as Record<string, string> | undefined),
          cookie: Object.entries(cookies)
            .map(([name, value]) => `${name}=${value}`)
            .join('; '),
        },
      }),
  };
}

/** The cookies of an answer, as a browser sends them back. */
export const cookiesOf = (res: Response): Record<string, string> =>
  Object.fromEntries(
    res.headers.getSetCookie().map((line) => {
      const pair = line.split(';')[0];
      return [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)];
    }),
  );
