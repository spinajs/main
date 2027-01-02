import 'mocha';
import { expect } from 'chai';
import { readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CONTROLLED_DESCRIPTOR_SYMBOL, NoStore, buildRoutePath } from '@spinajs/http';
import type { IControllerDescriptor, IRoute, Request } from '@spinajs/http';
import type { AuthnContext } from '@spinajs/authn/contracts';

import { AuthnRequestContextArg } from '../../src/args/authn.js';
import shipped from '../../src/config/authn-http.js';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src');

interface Mounted {
  controller: string;
  route: string;
  parameters: IRoute['Parameters'];
  noStore: boolean;
}

async function routesOf(dir: string): Promise<Mounted[]> {
  const out: Mounted[] = [];
  for (const file of readdirSync(join(SRC, dir)).filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'))) {
    const mod = (await import(pathToFileURL(join(SRC, dir, file)).href)) as Record<string, unknown>;
    for (const value of Object.values(mod)) {
      if (typeof value !== 'function') continue;
      const descriptor = Reflect.getMetadata(CONTROLLED_DESCRIPTOR_SYMBOL, value.prototype) as IControllerDescriptor | undefined;
      if (!descriptor?.Routes) continue;
      const base = descriptor.BasePath || value.name.toLowerCase();
      for (const [, route] of descriptor.Routes) out.push({ controller: value.name, route: `${String(route.Type).toUpperCase()} ${buildRoutePath(base, route)}`, parameters: route.Parameters, noStore: descriptor.Middlewares.some((m) => m.Type === NoStore) });
    }
  }
  return out;
}

const twice = (list: Mounted[]) => list.filter((m, i) => list.findIndex((x) => x.route === m.route) !== i).map((m) => `${m.route} (${m.controller})`);

describe('the controller route table', function () {
  this.timeout(30000);

  it('the shipped config scans v3/controllers, nothing else', () => {
    const dirs = shipped.system.dirs.controllers.map((d: string) => d.replace(/\\/g, '/'));
    expect(
      dirs.some((d: string) => d.endsWith('/v3/controllers')),
      'v3/controllers',
    ).to.eq(true);
    expect(dirs.filter((d: string) => !d.endsWith('/v3/controllers'))).to.deep.eq([]);
  });

  it('the controllers register no method and path twice', async () => {
    expect(twice(await routesOf('v3/controllers'))).to.deep.eq([]);
  });

  it('only the public keys may be kept by a cache', async () => {
    const cacheable = (await routesOf('v3/controllers')).filter((r) => !r.noStore).map((r) => r.route);
    expect(cacheable).to.deep.eq(['GET /.well-known/jwks.json']);
  });

  it('only the public routes whose action is not about the session of the caller leave it out of the context', async () => {
    const caller = { storage: { AuthnSession: { handle: { state: 'active' } } }, headers: {} } as unknown as Request;
    const without: string[] = [];
    for (const { route, parameters } of await routesOf('v3/controllers')) {
      for (const param of parameters.values()) {
        if (param.Type !== AuthnRequestContextArg.name) continue;
        const ctx = (await new AuthnRequestContextArg().extract({ Payload: {} }, [], param, caller)).Args as AuthnContext;
        if (!ctx.session) without.push(route);
      }
    }
    expect(without).to.have.members(['POST /auth/code/request', 'POST /auth/password/reset-request', 'POST /auth/password/reset', 'POST /auth/register', 'POST /auth/tokens/revoke', 'POST /auth/verify']);
  });
});
