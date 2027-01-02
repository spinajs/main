import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Class, IContainer } from '@spinajs/di';
import { fsService } from '@spinajs/fs';
import { BaseController, Controllers, HttpServer } from '@spinajs/http';
import { appEnvOf, sessionCookieName } from '@spinajs/authn-session';
import type { ISessionCookieConfig } from '@spinajs/authn-session';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import * as cs from 'cookie-signature';

// Registers the authn layer on the root container, as an app that imports the package does.
import '../../src/index.js';

export const COOKIE_SECRET = 'authn-http-test-' + 'Zx8q'.repeat(10);

export interface HttpAppOptions {
  /** The controllers of the app; nothing is scanned. */
  controllers: readonly Class<BaseController>[];
  /** The `authn` configuration over the schema defaults. */
  authn?: Record<string, unknown>;
  /** The `http` configuration over a free port and the cookie secret. */
  http?: Record<string, unknown>;
  /** The fakes of the suite, registered before anything resolves. */
  register?: (c: IContainer) => unknown;
}

export interface HttpAnswer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly text: string;
  /** The parsed JSON body; undefined when the answer is not JSON. */
  readonly body: unknown;
}

export interface HttpCall {
  method?: string;
  /** A list goes out as one header line per value. */
  headers?: Record<string, string | string[]>;
  /** A string goes out as it is, any other value as JSON. */
  body?: unknown;
}

export interface HttpApp extends TestApp {
  readonly origin: string;
  /** The `Cookie` header of a session, signed as the server signs it. */
  cookie(sessionId: string): string;
  /** One request; `target` is a path, or the full request target for one no browser sends. */
  send(target: string, call?: HttpCall): Promise<HttpAnswer>;
}

/** Registers `value` under `name`, by which the registries of authn look a service up. */
export function bind(c: IContainer, base: Class<unknown>, name: string, value: unknown): void {
  c.register({ [name]: () => value }[name]).as(base);
}

/** An app on the root container with its http server on a free port; `dispose()` stops both. */
export async function startHttpApp({ controllers, authn = {}, http = {}, register }: HttpAppOptions): Promise<HttpApp> {
  const app = await createTestApp({
    config: {
      logger: { targets: [{ name: 'Memory', type: 'MemoryTarget' }], rules: [{ name: '*', level: 'warn', target: 'Memory' }] },
      // The providers that @spinajs/http ships in its configuration file, which is not read here.
      fs: {
        defaultProvider: '__fs_controller_cache__',
        providers: [
          { service: 'fsNative', name: '__fs_controller_cache__', basePath: join(process.cwd(), '__cache__', '__controllers__') },
          { service: 'fsNative', name: '__fs_http_response_templates__', basePath: join(process.cwd(), '..', 'http', 'lib', 'views', 'responses') },
        ],
      },
      http: { port: 0, cookie: { secret: COOKIE_SECRET }, ...http },
      authn,
    },
    register: async (c) => {
      for (const type of controllers) c.register(type).as(BaseController);
      await register?.(c);
    },
    resolve: [fsService, Controllers],
  });
  const server = await app.resolve(HttpServer);
  await server.start();
  const { port } = server.Server.address() as AddressInfo;
  const cookieName = sessionCookieName(app.config.get<ISessionCookieConfig>('authn.session.cookie'), appEnvOf(app.config));

  return Object.assign(app, {
    origin: `http://127.0.0.1:${port}`,
    cookie: (sessionId: string) => `${cookieName}=${encodeURIComponent('s:' + cs.sign(sessionId, COOKIE_SECRET))}`,
    // Not fetch: it joins repeated headers into one line and sends no absolute-form target.
    send: (target: string, { method = 'GET', headers = {}, body }: HttpCall = {}) =>
      new Promise<HttpAnswer>((resolve, reject) => {
        const json = body !== undefined && typeof body !== 'string';
        const call = request({ host: '127.0.0.1', port, method, path: target, agent: false, headers: { accept: 'application/json', ...(json ? { 'content-type': 'application/json' } : {}), ...headers } }, (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('error', reject);
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            const isJson = /json/i.test(res.headers['content-type'] ?? '');
            resolve({ status: res.statusCode ?? 0, headers: res.headers, text, body: isJson && text !== '' ? JSON.parse(text) : undefined });
          });
        });
        call.on('error', reject);
        call.end(json ? JSON.stringify(body) : body);
      }),
  });
}
