import 'mocha';
import { expect } from 'chai';
import { fileURLToPath } from 'node:url';
import type { TestApp } from '@spinajs/testing';
import { ArticlesController } from '../../compiler/test/fixtures/app-basic/src/controllers/articles.js';
import { HealthController } from '../../compiler/test/fixtures/app-basic/src/controllers/HealthController.js';
import { UsersController } from '../../compiler/test/fixtures/app-basic/src/controllers/users.js';
import { generateClientFiles } from '../src/index.js';
import { appBasicManifest } from './support/fixture.js';
import { startApp } from './support/harness.js';
import { clearLoaded, loadZod, type SafeParse } from './support/zod.js';

const appBasicRoot = fileURLToPath(new URL('../../compiler/test/fixtures/app-basic', import.meta.url));

type Send = (baseUrl: string, value: unknown) => Promise<Response>;
type RouteSchemas = Record<string, Record<string, Record<string, SafeParse>>>;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isSafeParse = (value: unknown): value is SafeParse => isRecord(value) && typeof value.safeParse === 'function';

function entriesOf(value: unknown, what: string): [string, unknown][] {
  if (!isRecord(value)) throw new Error(`${what} is not an object`);
  return Object.entries(value);
}

/** The `routeSchemas` export of a loaded `client.zod.ts`, checked down to each argument's schema. */
function routeSchemasOf(module: Record<string, unknown>): RouteSchemas {
  const out: RouteSchemas = {};
  for (const [controller, routes] of entriesOf(module.routeSchemas, 'routeSchemas')) {
    const ofController: Record<string, Record<string, SafeParse>> = {};
    for (const [route, args] of entriesOf(routes, `routeSchemas.${controller}`)) {
      const ofRoute: Record<string, SafeParse> = {};
      for (const [arg, schema] of entriesOf(args, `routeSchemas.${controller}.${route}`)) {
        if (!isSafeParse(schema)) throw new Error(`routeSchemas.${controller}.${route}.${arg} is not a zod schema`);
        ofRoute[arg] = schema;
      }
      ofController[route] = ofRoute;
    }
    out[controller] = ofController;
  }
  return out;
}

const postJson =
  (path: string): Send =>
  (baseUrl, value) =>
    fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(value) });

const jsonQuery =
  (path: string, name: string): Send =>
  (baseUrl, value) =>
    fetch(`${baseUrl}${path}?${name}=${encodeURIComponent(JSON.stringify(value))}`, { headers: { accept: 'application/json' } });

const pathParam =
  (template: string): Send =>
  (baseUrl, value) =>
    fetch(`${baseUrl}${template.replace('{id}', encodeURIComponent(String(value)))}`, { headers: { accept: 'application/json' } });

interface Probe {
  controller: string;
  route: string;
  arg: string;
  send: Send;
  values: unknown[];
}

const PROBES: Probe[] = [
  {
    controller: 'users',
    route: 'create',
    arg: 'body',
    send: postJson('/users/create'),
    // An accepted email has no '@': the handler then answers a validation problem without adding a user, and the
    // other e2e suites of this process see the fixture's user list unchanged.
    values: [{ email: 'nope' }, { email: 'nope', name: 'Ada' }, { email: 'nope', extra: 1 }, {}, { email: 1 }, { email: 'nope', name: 2 }, { email: null }, { name: 'Ada' }],
  },
  { controller: 'articles', route: 'add', arg: 'body', send: postJson('/articles/add'), values: [{ title: 'a' }, { title: '' }, { title: 'a', extra: true }, {}, { title: 1 }, { title: null }] },
  {
    controller: 'users',
    route: 'list',
    arg: 'query',
    send: jsonQuery('/users/list', 'query'),
    values: [{}, { page: 2 }, { page: '2' }, { page: 1, perPage: '10' }, { page: true }, { page: 'x' }, { perPage: '1.5x' }, { extra: 1 }],
  },
  { controller: 'users', route: 'get', arg: 'id', send: pathParam('/users/{id}'), values: ['1', '2', '1.5', '-1', 'abc', 'Infinity', '1e400'] },
  { controller: 'articles', route: 'read', arg: 'id', send: pathParam('/articles/{id}'), values: ['1', '0', 'x', 'NaN'] },
];

const NOT_PROBED: Record<string, string> = {
  'users.avatar.id': 'a multipart route: it needs a file part, and this suite sends JSON',
};

const key = (p: Probe) => `${p.controller}.${p.route}.${p.arg}`;

describe('generated zod against a booted app-basic, with the server as the referee', function () {
  this.timeout(120000);

  let app: TestApp | undefined;
  let baseUrl = '';
  let routeSchemas: RouteSchemas = {};
  let diagnostics: unknown[] = [];

  const schemaOf = (p: Probe): SafeParse => {
    const schema = routeSchemas[p.controller]?.[p.route]?.[p.arg];
    if (!schema) throw new Error(`routeSchemas has no ${key(p)}`);
    return schema;
  };

  before(async () => {
    const manifest = await appBasicManifest();
    const zod = (await generateClientFiles({ manifest, zod: true })).find((f) => f.path === 'client.zod.ts');
    if (!zod) throw new Error('generateClientFiles wrote no client.zod.ts');
    diagnostics = zod.diagnostics ?? [];
    routeSchemas = routeSchemasOf(await loadZod(zod.contents));
    // The fixture's controllers run from src under ts-node, not from the compiled lib the manifest names.
    const started = await startApp([HealthController, UsersController, ArticlesController], { ...manifest, app: { ...manifest.app, root: appBasicRoot, outDir: 'src' } });
    app = started.app;
    baseUrl = started.baseUrl;
  });

  after(async () => {
    await app?.dispose();
    clearLoaded();
  });

  it('has no diagnostic for app-basic, so no schema is knowingly looser than the server', () => {
    expect(diagnostics).to.deep.equal([]);
  });

  it('probes every argument schema in routeSchemas', () => {
    const all = Object.entries(routeSchemas).flatMap(([controller, routes]) => Object.entries(routes).flatMap(([route, args]) => Object.keys(args).map((arg) => `${controller}.${route}.${arg}`)));
    const probed = new Set(PROBES.map(key));
    expect(all.filter((k) => !probed.has(k) && !(k in NOT_PROBED))).to.deep.equal([]);
  });

  it('gives every probe values zod accepts and values it rejects', () => {
    for (const p of PROBES) {
      const verdicts = p.values.map((v) => schemaOf(p).safeParse(v).success);
      expect(verdicts, key(p)).to.include(true);
      expect(verdicts, key(p)).to.include(false);
    }
  });

  for (const probe of PROBES) {
    for (const value of probe.values) {
      it(`${key(probe)} ${JSON.stringify(value)}`, async () => {
        const accepted = schemaOf(probe).safeParse(value).success;
        const res = await probe.send(baseUrl, value);
        await res.arrayBuffer();
        if (accepted) {
          expect([200, 404], 'zod accepts it, so the handler must run: 200, or 404 for an id it does not know').to.include(res.status);
        } else {
          expect(res.status, 'zod rejects it, so the server must answer 400').to.equal(400);
        }
      });
    }
  }
});
