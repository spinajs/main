import 'mocha';
import { expect } from 'chai';
import { createConfig, lintFromString } from '@redocly/openapi-core';
import { PROBLEM_DETAILS_SCHEMA } from '@spinajs/http';
import type { ControllerEntry, Manifest, RouteEntry, ServiceEntry } from '@spinajs/manifest';
import { manifestToOpenApi } from '../src/index.js';
import { createComponentRegistry } from '../src/components.js';
import { validateRefs } from '../src/refs.js';
import { appBasicManifest } from './support/fixture.js';

const options = { title: 'app-basic', version: '1.0.0', errorSchema: PROBLEM_DETAILS_SCHEMA };
type Json = Record<string, unknown>;

const lint = async (document: unknown): Promise<string[]> => {
  const config = await createConfig({ extends: ['minimal'] });
  const problems = await lintFromString({ source: JSON.stringify(document), absoluteRef: 'x.openapi.json', config });
  return problems.filter((p) => p.severity === 'error').map((p) => p.message);
};

describe('manifestToOpenApi fix round 1', () => {
  let manifest: Manifest;
  const routeOf = (m: Manifest, path: string) => m.controllers.flatMap((c) => c.routes).find((r) => r.fullPath === path)!;
  const withSchemas = (schemas: Record<string, unknown>, returnId: string): Manifest => {
    const copy = structuredClone(manifest);
    Object.assign(copy.schemas, schemas);
    routeOf(copy, '/users/:id').returnType = { text: 'X', schema: returnId };
    return copy;
  };

  before(async () => {
    manifest = await appBasicManifest();
  });

  it('falls back to the built-in problem+json schema without options and equals the http one', () => {
    const out = manifestToOpenApi(manifest, { title: 't', version: '1' });
    const reference = createComponentRegistry({ 'spinajs/http/ProblemDetails': PROBLEM_DETAILS_SCHEMA });
    reference.ref('spinajs/http/ProblemDetails');
    expect(out.components!.schemas!.ProblemDetails).to.deep.equal(reference.schemas().ProblemDetails);
  });

  it('prefers the errorSchema option over the built-in schema', () => {
    const out = manifestToOpenApi(manifest, { title: 't', version: '1', errorSchema: { type: 'object', title: 'custom' } });
    expect(out.components!.schemas!.ProblemDetails).to.deep.equal({ type: 'object', title: 'custom' });
  });

  it('turns draft-07 tuples into prefixItems', async () => {
    const m = withSchemas(
      {
        'spinajs/t/Closed': { type: 'object', properties: { p: { type: 'array', items: [{ type: 'string' }, { type: 'number' }], additionalItems: false } } },
        'spinajs/t/Open': { type: 'array', items: [{ type: 'string' }], additionalItems: { type: 'number' } },
      },
      'spinajs/t/Closed',
    );
    routeOf(m, '/users/:id').params.push({ index: 5, name: 'q', kind: 'FromBody', runtimeType: { text: 'X', schema: 'spinajs/t/Open' }, required: true, wire: { in: 'body', shape: 'whole' } });
    const out = manifestToOpenApi(m, options);
    const closed = out.components!.schemas!.Closed as Json;
    expect((closed.properties as Json).p).to.deep.equal({ type: 'array', prefixItems: [{ type: 'string' }, { type: 'number' }], items: false });
    const text = JSON.stringify(out);
    expect(text).to.not.include('additionalItems').and.not.include('"items":[');
    expect(text).to.include('"prefixItems":[{"type":"string"}],"items":{"type":"number"}');
    expect(await lint(out)).to.deep.equal([]);
  });

  it('hoists $defs into components so local refs resolve', () => {
    const m = withSchemas({ 'spinajs/t/D': { type: 'object', properties: { a: { $ref: '#/$defs/Inner' } }, $defs: { Inner: { type: 'object', properties: { b: { type: 'string' } } } } } }, 'spinajs/t/D');
    const out = manifestToOpenApi(m, options);
    const a = ((out.components!.schemas!.D as Json).properties as Json).a as { $ref: string };
    expect(a.$ref).to.match(/^#\/components\/schemas\//);
    expect(out.components!.schemas).to.have.property(a.$ref.split('/').pop()!);
    expect(JSON.stringify(out)).to.not.include('$defs');
  });

  it('throws naming an unresolvable $ref and where it appeared', () => {
    const m = withSchemas({ 'spinajs/t/Bad': { type: 'object', properties: { a: { $ref: '#/definitions/Nope' } } } }, 'spinajs/t/Bad');
    expect(() => manifestToOpenApi(m, options)).to.throw(/#\/definitions\/Nope[\s\S]*spinajs\/t\/Bad/);
  });

  it('does not resolve $ref against prototype keys', () => {
    const m = withSchemas({ 'spinajs/t/Proto': { type: 'object', properties: { a: { $ref: 'toString' } } } }, 'spinajs/t/Proto');
    expect(() => manifestToOpenApi(m, options)).to.throw(/toString/);
  });

  it('validateRefs reports a dangling ref with its location', () => {
    const bad = { paths: { '/a': { get: { responses: { 200: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Missing' } } } } } } } }, components: { schemas: {} } };
    expect(() => validateRefs(bad)).to.throw(/Missing[\s\S]*\/a/);
  });

  it('leaves enum, const and default values untouched', () => {
    const registry = createComponentRegistry({ 'spinajs/a/T': { type: 'object', default: { 'x-a': 1, $ref: 'y' }, properties: { e: { enum: [{ 'x-b': 1 }] } } } });
    registry.ref('spinajs/a/T');
    expect(registry.schemas()).to.deep.equal({ T: { type: 'object', default: { 'x-a': 1, $ref: 'y' }, properties: { e: { enum: [{ 'x-b': 1 }] } } } });
  });

  it('lets a route-level @Access win over an anonymous controller', () => {
    const m = structuredClone(manifest);
    const route = routeOf(m, '/users/:id');
    m.controllers.find((c) => c.routes.includes(route) || c.routes.some((r) => r.fullPath === route.fullPath))!.allowAnonymous = true;
    route.access = ['user:read'];
    delete route.allowAnonymous;
    const op = manifestToOpenApi(m, options).paths!['/users/{id}']!.get! as unknown as Json;
    expect(op['x-authz-permission']).to.deep.equal(['user:read']);
    expect(op).to.not.have.property('x-authz-anonymous');
  });

  it('documents a route whose rule names no readable permission as guarded: 401, 403 and x-authz-permission []', () => {
    const m = structuredClone(manifest);
    const route = routeOf(m, '/users/:id');
    route.access = [];
    delete route.allowAnonymous;
    route.public = 'contradiction';
    const op = manifestToOpenApi(m, { ...options, securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } }).paths!['/users/{id}']!.get! as unknown as Json;
    expect(op['x-authz-permission']).to.deep.equal([]);
    expect(op).to.not.have.property('x-authz-resource');
    expect(op).to.not.have.property('security');
    expect(Object.keys(op.responses as Json)).to.include.members(['401', '403']);
  });

  it('still applies an anonymous controller to routes without access', () => {
    const m = structuredClone(manifest);
    const route = routeOf(m, '/users/:id');
    m.controllers.find((c) => c.routes.some((r) => r.fullPath === route.fullPath))!.allowAnonymous = true;
    delete route.access;
    delete route.allowAnonymous;
    const op = manifestToOpenApi(m, options).paths!['/users/{id}']!.get! as unknown as Json;
    expect(op['x-authz-anonymous']).to.equal(true);
  });

  describe('@Public', () => {
    const publicUsers = (mark: (route: ReturnType<typeof routeOf>, owner: Manifest['controllers'][number]) => void): Json => {
      const m = structuredClone(manifest);
      const route = routeOf(m, '/users/:id');
      mark(route, m.controllers.find((c) => c.routes.some((r) => r.fullPath === route.fullPath))!);
      return manifestToOpenApi(m, { ...options, securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } }).paths!['/users/{id}']!.get!;
    };

    it('opts a public route out of the document security without authz vendor extensions', () => {
      const op = publicUsers((route) => {
        delete route.access;
        delete route.allowAnonymous;
        route.public = 'open on purpose';
      });
      expect(op.security).to.deep.equal([]);
      expect(op).to.not.have.property('x-authz-anonymous');
      expect(op).to.not.have.property('x-authz-permission');
      expect(Object.keys(op.responses as Json)).to.not.include.members(['401', '403']);
    });

    it('applies a public controller to its routes without access', () => {
      const op = publicUsers((route, owner) => {
        delete route.access;
        delete route.allowAnonymous;
        owner.public = 'open on purpose';
      });
      expect(op.security).to.deep.equal([]);
    });

    it('keeps the guard of a route that is also @Access (doctor warns about the pair)', () => {
      const op = publicUsers((route) => {
        route.access = ['user:read'];
        delete route.allowAnonymous;
        route.public = 'contradiction';
      });
      expect(op).to.not.have.property('security');
      expect(op['x-authz-permission']).to.deep.equal(['user:read']);
    });

    it('keeps the guard of a controller rule whose permissions the build could not read', () => {
      const op = publicUsers((route, owner) => {
        delete route.access;
        delete route.allowAnonymous;
        owner.access = [];
        route.public = 'contradiction';
      });
      expect(op).to.not.have.property('security');
      expect(op['x-authz-permission']).to.deep.equal([]);
      expect(Object.keys(op.responses as Json)).to.include.members(['401', '403']);
    });

    it('leaves a route without the marker under the document security', () => {
      const op = publicUsers(() => undefined);
      expect(op).to.not.have.property('security');
    });
  });

  it('types file responses and raw bodies as binary', () => {
    const m = structuredClone(manifest);
    const upload = routeOf(m, '/users/:id/avatar');
    const owner = m.controllers.find((c) => c.routes.some((r) => r.fullPath === upload.fullPath))!;
    const download = structuredClone(upload);
    download.method = 'file';
    download.fullPath = '/users/:id/avatar.bin';
    download.params = [];
    download.handler = 'download';
    download.returnType = { text: 'Buffer' };
    owner.routes.push(download);
    upload.params = [...upload.params.filter((p) => p.kind !== 'FromFile'), { index: 9, name: 'raw', kind: 'RawBodyRouteArgs', runtimeType: { text: 'Buffer' }, required: true, wire: { in: 'body', shape: 'whole' } }];
    const out = manifestToOpenApi(m, options);
    expect(out.paths!['/users/{id}/avatar.bin']!.get!.responses['200']).to.deep.equal({ description: 'Successful response', content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } });
    const body = out.paths!['/users/{id}/avatar']!.post!.requestBody as unknown as { content: Record<string, { schema: Json }> };
    expect(body.content).to.deep.equal({ 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } });
  });

  it('types a request stream body as binary', () => {
    const m = structuredClone(manifest);
    const upload = routeOf(m, '/users/:id/avatar');
    upload.params = [...upload.params.filter((p) => p.kind !== 'FromFile'), { index: 9, name: 'body', kind: 'RequestStreamArg', runtimeType: { text: 'Readable' }, required: true, wire: { in: 'body', shape: 'whole' } }];
    const body = manifestToOpenApi(m, options).paths!['/users/{id}/avatar']!.post!.requestBody as unknown as { content: Record<string, { schema: Json }> };
    expect(body.content).to.deep.equal({ 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } });
  });

  it('rejects a file route that collides with a get on the same path', () => {
    const m = structuredClone(manifest);
    const get = routeOf(m, '/users/:id');
    const owner = m.controllers.find((c) => c.routes.some((r) => r.fullPath === get.fullPath))!;
    const clash = structuredClone(get);
    clash.method = 'file';
    clash.handler = 'clash';
    owner.routes.push(clash);
    expect(() => manifestToOpenApi(m, options)).to.throw(/GET[\s\S]*\/users\/\{id\}/);
  });

  it('declares route tags at the top level', () => {
    const m = structuredClone(manifest);
    routeOf(m, '/users/list').doc = { tags: ['extra'] };
    expect(manifestToOpenApi(m, options).tags!.map((t) => t.name)).to.include('extra');
  });
});

describe('top-level security', () => {
  let manifest: Manifest;
  const schemes = { cookieAuth: { type: 'apiKey', in: 'cookie', name: 'ssid' }, other: { type: 'http', scheme: 'bearer' } } as const;

  before(async () => {
    manifest = await appBasicManifest();
  });

  it('requires the first security scheme document-wide; anonymous operations keep security: []', () => {
    const out = manifestToOpenApi(manifest, { title: 't', version: '1', securitySchemes: { ...schemes } });
    expect(out.security).to.deep.equal([{ cookieAuth: [] }]);
    expect(out.paths!['/health/get']!.get!.security).to.deep.equal([]);
  });

  it('takes an explicit security requirement over the derived one', () => {
    const out = manifestToOpenApi(manifest, { title: 't', version: '1', securitySchemes: { ...schemes }, security: [{ other: [] }] });
    expect(out.security).to.deep.equal([{ other: [] }]);
  });

  it('emits no top-level security without schemes', () => {
    expect(manifestToOpenApi(manifest, { title: 't', version: '1' })).to.not.have.property('security');
  });

  describe('the @security tag of a route', () => {
    type Requirements = NonNullable<NonNullable<RouteEntry['doc']>['security']>;
    const cookie = [{ cookieAuth: [] }];

    /** The document of a user route that carries `security` and only the marks given. */
    const documentOf = (security: Requirements, marks: Pick<RouteEntry, 'access' | 'allowAnonymous' | 'public'> = {}, declared: Record<string, (typeof schemes)[keyof typeof schemes]> = schemes) => {
      const m = structuredClone(manifest);
      const route = m.controllers.flatMap((c) => c.routes).find((r) => r.fullPath === '/users/:id')!;
      delete route.access;
      delete route.allowAnonymous;
      Object.assign(route, marks, { doc: { ...route.doc, security } });
      return manifestToOpenApi(m, { title: 't', version: '1', securitySchemes: declared, security: [{ other: [] }] });
    };

    /** The security of that route; undefined inherits the document's. */
    const securityOf = (...args: Parameters<typeof documentOf>): unknown => documentOf(...args).paths!['/users/{id}']!.get!.security;

    it('wins over @Public, which only says why no guard is declared', () => {
      expect(securityOf(cookie, { public: 'the action checks the session' })).to.deep.equal(cookie);
    });

    it('names the scheme of an unmarked and of a guarded route', () => {
      expect(securityOf([...cookie, { other: [] }])).to.deep.equal([...cookie, { other: [] }]);
      expect(securityOf(cookie, { access: ['user:read'] })).to.deep.equal(cookie);
    });

    it('gives a document that lints clean, with one scheme and with two', async () => {
      expect(await lint(documentOf(cookie))).to.deep.equal([]);
      expect(await lint(documentOf([...cookie, { other: [] }]))).to.deep.equal([]);
    });

    it('opens a route with [], but not one its guard still refuses', () => {
      expect(securityOf([])).to.deep.equal([]);
      expect(securityOf([], { access: ['user:read'] })).to.equal(undefined);
    });

    it('leaves an anonymous route open', () => {
      expect(securityOf(cookie, { allowAnonymous: true })).to.deep.equal([]);
    });

    it('warns once for each scheme the document does not declare, and only for a tag it reads', () => {
      const m = structuredClone(manifest);
      const tag = (path: string, security: Requirements, marks: Pick<RouteEntry, 'allowAnonymous'> = {}) => {
        const route = m.controllers.flatMap((c) => c.routes).find((r) => r.fullPath === path)!;
        Object.assign(route, marks, { doc: { ...route.doc, security } });
      };
      tag('/users/:id', [...cookie, { misspelt: [] }, { other: [] }]);
      tag('/users/create', cookie);
      tag('/health/get', [{ unread: [] }], { allowAnonymous: true });
      const warned: string[] = [];
      manifestToOpenApi(m, { title: 't', version: '1', securitySchemes: { other: schemes.other }, warn: (message) => warned.push(message) });

      expect(warned).to.have.length(2);
      expect(warned.find((w) => w.includes("'cookieAuth'"))).to.include('2 operation(s)');
      expect(warned.find((w) => w.includes("'misspelt'"))).to.include('Users_get');
    });

    it('drops a scheme the document does not declare, and never opens the route for it', () => {
      expect(securityOf([...cookie, { other: [] }], {}, { other: schemes.other })).to.deep.equal([{ other: [] }]);
      expect(securityOf(cookie, { public: 'the action checks the session' }, { other: schemes.other })).to.equal(undefined);
    });
  });
});

describe('inherited routes', () => {
  let manifest: Manifest;
  const source = { file: 'src/x.ts', line: 1, col: 1, package: 'app' };
  const getById = (fullPath: string, returnSchema: string, inheritedFrom?: string): RouteEntry => ({
    method: 'get',
    path: ':id',
    handler: 'get',
    fullPath,
    params: [{ index: 0, name: 'id', kind: 'FromParams', runtimeType: { text: 'number' }, required: true, wire: { in: 'path', name: 'id', shape: 'value' } }],
    returnType: { text: returnSchema.split('/').pop()!, schema: returnSchema },
    policies: [],
    middlewares: [],
    ...(inheritedFrom ? { inheritedFrom } : {}),
    source,
  });
  const entry = (id: string, className: string, basePath: string, routes: RouteEntry[], bases?: string[]): ControllerEntry => ({ id, className, basePath, mountPath: basePath, policies: [], middlewares: [], routes, ...(bases ? { bases } : {}), source });
  const dto = { type: 'object', properties: { id: { type: 'number' } }, required: ['id'] };
  const withControllers = (controllers: ControllerEntry[], services: ServiceEntry[] = []): Manifest => ({
    ...structuredClone(manifest),
    controllers,
    services,
    schemas: { ...manifest.schemas, 'spinajs/app/ArticleDto': dto, 'spinajs/app/TagDto': dto, 'spinajs/app/ProfileDto': dto },
  });
  const okSchema = (operation: unknown): string => JSON.stringify((operation as { responses: Record<string, unknown> }).responses['200']);

  before(async () => {
    manifest = await appBasicManifest();
  });

  it('documents a route on each controller that inherits it, under its path and with the type it binds', () => {
    const doc = manifestToOpenApi(
      withControllers([
        entry('app:ArticlesController', 'ArticlesController', 'articles', [getById('/articles/:id', 'spinajs/app/ArticleDto', 'app:BaseCrud')], ['app:BaseCrud']),
        entry('app:TagsController', 'TagsController', 'tags', [getById('/tags/:id', 'spinajs/app/TagDto', 'app:BaseCrud')], ['app:BaseCrud']),
      ]),
      options,
    );
    expect(doc.paths!['/articles/{id}']!.get!.operationId).to.equal('Articles_get');
    expect(doc.paths!['/tags/{id}']!.get!.operationId).to.equal('Tags_get');
    expect(okSchema(doc.paths!['/articles/{id}']!.get)).to.include('"#/components/schemas/ArticleDto"');
    expect(okSchema(doc.paths!['/tags/{id}']!.get)).to.include('"#/components/schemas/TagDto"');
  });

  it('documents a class @Access of the subclass on an inherited operation', () => {
    const sub = entry('app:ArticlesController', 'ArticlesController', 'articles', [getById('/articles/:id', 'spinajs/app/ArticleDto', 'app:BaseCrud')], ['app:BaseCrud']);
    const doc = manifestToOpenApi(withControllers([{ ...sub, access: ['article:read'] }]), options);
    const op = doc.paths!['/articles/{id}']!.get! as Record<string, unknown>;
    expect(op['x-authz-permission']).to.deep.equal(['article:read']);
    expect(op['x-authz-resource']).to.deep.equal({ type: 'article' });
  });

  it('documents only the subclass of a controller it is registered over', () => {
    const pkg = entry('@x/users:ProfilesController', 'ProfilesController', 'profiles', [getById('/profiles/:id', 'spinajs/app/ProfileDto')]);
    const app = entry('app:AppProfilesController', 'AppProfilesController', 'profiles', [getById('/profiles/:id', 'spinajs/app/ProfileDto', '@x/users:ProfilesController')], ['@x/users:ProfilesController']);
    const registration: ServiceEntry = { id: 'app:AppProfilesController', className: 'AppProfilesController', registeredAs: ['ProfilesController'], lifetime: 'singleton', async: false, bootstrapper: false, ctorInjects: [], propertyInjects: [], source };
    const doc = manifestToOpenApi(withControllers([pkg, app], [registration]), options);
    const operations = Object.entries(doc.paths!).flatMap(([path, item]) => Object.values(item as Record<string, { operationId: string }>).map((op) => `${path} ${op.operationId}`));
    expect(operations).to.deep.equal(['/profiles/{id} AppProfiles_get']);
  });
});
