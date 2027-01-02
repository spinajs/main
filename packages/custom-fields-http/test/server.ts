import type { AddressInfo } from 'node:net';
import type { Principal } from '@spinajs/authz';
import { PrincipalSource } from '@spinajs/authz-http';
import { userPrincipal } from '@spinajs/authz-testing';
import { CustomFieldDefinitions } from '@spinajs/custom-fields';
import { fsService } from '@spinajs/fs';
import { Controllers, HttpServer } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import type { TestApp } from '@spinajs/testing';

export const COLOR = {
  key: 'color',
  type: 'enum',
  labels: { en: 'Color', pl: 'Kolor' },
  options: { choices: [{ value: 'red', labels: { en: 'Red', pl: 'Czerwony' } }, { value: 'blue', labels: { en: 'Blue' } }] },
  filterable: true,
};

/** `x-user: <id>` signs the request in, as a member of both tenants. */
export class HeaderPrincipalSource extends PrincipalSource {
  public readonly name = 'test-header';
  public readonly order = 0;

  public authenticate(req: Request): Promise<Principal | null> {
    const id = req.headers['x-user'];
    return Promise.resolve(typeof id === 'string' ? userPrincipal(id, { attributes: { tenants: ['acme', 'globex'] } }) : null);
  }
}

export const ROUTES: [string, string, unknown?][] = [
  ['GET', 'cfx_customers'],
  ['POST', 'cfx_customers', COLOR],
  ['PATCH', 'cfx_customers/color', { required: true }],
  ['DELETE', 'cfx_customers/color'],
];

export const WRITES = ROUTES.slice(1);

/** Every route, in an order in which each of them can answer 200. */
export const IN_ORDER = [WRITES[0], ROUTES[0], ...WRITES.slice(1)];

/** Serves a new app for each test of the describe; `seed` runs before it. */
export function useServer(boot: () => Promise<TestApp>, seed?: (app: TestApp) => Promise<void>) {
  let app: TestApp;
  let server: HttpServer;
  beforeEach(async () => {
    app = await boot();
    await migrateTestDatabase(app.container);
    await app.resolve(fsService);
    await app.resolve(Controllers);
    server = await app.resolve(HttpServer);
    await server.start();
    await seed?.(app);
  });
  afterEach(async () => {
    await server.stop();
    await app.dispose();
  });

  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = { 'x-user': 'admin' }) => {
    const response = await fetch(`http://127.0.0.1:${(server.Server.address() as AddressInfo).port}/custom-fields/${path}`, {
      method,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: (text === '' ? undefined : JSON.parse(text)) as unknown };
  };
  return { call, service: () => app.resolve(CustomFieldDefinitions) };
}
