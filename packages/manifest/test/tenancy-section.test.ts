import { expect } from 'chai';
import 'mocha';
import { DECLARED_ENTRY_TENANCY, hashManifest, mergeFragments, mountsTenantMiddleware, mountsTenantMiddlewareWithOptions, undeclaredTenancy, validateFragment, validateManifest } from '../src/index.js';
import type { AuthzSection, Manifest, ModelEntry, ModelTenant, TenancyEntryPoint, TenancyReach, TenancySection } from '../src/index.js';
import { controllerEntry, fragment, routeEntry, src } from './support.js';

const meta = (names: string[]): { app: Manifest['app']; packages: Manifest['packages']; generatedAt: string } => ({
  app: { name: 'app', version: '1.0.0', root: '.', outDir: 'lib' },
  packages: names.map((name) => ({ name, version: '1.0.0', entry: 'lib/index.js', outDir: 'lib', fragment: `${name}/lib/manifest.fragment.json` })),
  generatedAt: '2026-01-01T00:00:00.000Z',
});

const model = (pkg: string, className: string, tenant?: ModelTenant): ModelEntry => ({
  id: `${pkg}:${className}`, className, tableName: className.toLowerCase(), columns: [], relations: [], ...(tenant ? { tenant } : {}), source: src(pkg),
});

const section = (over: Partial<TenancySection> = {}): TenancySection => ({ models: [], entryPoints: [], escapes: [], ignores: [], ...over });
const authz = (...entryPoints: AuthzSection['entryPoints']): AuthzSection => ({ resources: [], permissions: [], entryPoints, findings: [], ignores: [], flow: { entryPoints: 0, unresolvedRoots: 0, opaqueCalls: 0, externalCalls: 0, foreignModelQueries: 0 } });
const route = (id: string, over: Partial<TenancyEntryPoint> = {}): TenancyEntryPoint => ({ kind: 'route', id, tenancy: 'none', source: src(), ...over });

describe('manifest tenancy section', () => {
  it('validates a fragment with a tenancy section and tenant models', () => {
    const tenancy = section({
      models: [{ model: 'app:Invoice', tenant: { isolation: 'schema', column: false, rls: true }, source: src() }],
      entryPoints: [
        route('GET /health'),
        route('GET /invoices/:id', { tenancy: 'required', declared: 'TenantRoute' }),
        route('POST /reports/run', { tenancy: 'all', declared: 'AllTenants', reason: 'monthly revenue report' }),
        { kind: 'schedule', id: 'close-day', tenancy: 'each', declared: 'each', source: src() },
        { kind: 'queue-handler', id: 'job:Recount', tenancy: 'none', declared: 'carry', source: src() },
      ],
      escapes: [{ kind: 'acrossTenants', reason: 'nightly dunning report', model: 'Invoice', source: src() }, { kind: 'runAcrossTenants', source: src() }],
      ignores: [{ code: 'TEN002', reason: 'usage export', source: src() }],
    });
    const models = [model('app', 'Invoice', { isolation: 'schema', column: false, rls: true }), model('app', 'Payment', { column: 'org_id' }), model('app', 'Note', {})];
    expect(validateFragment(fragment('app', { models, tenancy }))).to.deep.equal([]);
  });

  it('rejects an isolation, an entry tenancy or a declaration outside the contract', () => {
    const invalid = (tenancy: unknown): string[] => validateFragment({ ...fragment('app'), tenancy });
    expect(invalid(section())).to.deep.equal([]);
    expect(invalid({ ...section(), models: [{ model: 'app:A', tenant: { isolation: 'database' }, source: src() }] })).to.not.be.empty;
    expect(invalid({ ...section(), entryPoints: [{ ...route('GET /a'), tenancy: 'optional' }] })).to.not.be.empty;
    expect(invalid({ ...section(), entryPoints: [{ ...route('GET /a'), declared: 'Tenant' }] })).to.not.be.empty;
  });

  it('accepts an escape of kind mark, a hand-written across-tenants mark, and no other kind', () => {
    expect(validateFragment(fragment('app', { tenancy: section({ escapes: [{ kind: 'mark', source: src() }] }) }))).to.deep.equal([]);
    expect(validateFragment({ ...fragment('app'), tenancy: { ...section(), escapes: [{ kind: 'symbol', source: src() }] } })).to.not.be.empty;
  });

  it('validates the reaches of the flow pass, concatenates them dependencies first, and leaves the key out when there are none', () => {
    const reach = (pkg: string, kind: TenancyReach['kind']): TenancyReach => ({ kind, entry: { kind: 'route', id: 'GET /a' }, ...(kind === 'query' ? { model: 'Invoice' } : {}), path: 'A.a -> B.b (injected)', source: src(pkg) });
    expect(validateFragment(fragment('app', { tenancy: section({ reaches: [reach('app', 'query'), reach('app', 'escape')] }) }))).to.deep.equal([]);
    expect(validateFragment({ ...fragment('app'), tenancy: { ...section(), reaches: [{ ...reach('app', 'query'), kind: 'read' }] } })).to.not.be.empty;
    const lib = fragment('lib', { tenancy: section({ reaches: [reach('lib', 'escape')] }) });
    const app = fragment('app', { tenancy: section({ reaches: [reach('app', 'query')] }) });
    expect(mergeFragments(app, [lib], meta(['lib', 'app'])).tenancy?.reaches?.map((r) => r.source.package)).to.deep.equal(['lib', 'app']);
    expect(mergeFragments(fragment('app', { tenancy: section() }), [], meta(['app'])).tenancy).to.not.have.property('reaches');
  });

  it('maps what is declared to an entry tenancy, and an entry point that declares nothing to none unless TenantMiddleware is mounted on every route', () => {
    expect(DECLARED_ENTRY_TENANCY).to.deep.equal({ TenantRoute: 'required', NoTenant: 'none', AllTenants: 'all', carry: 'none', required: 'required', none: 'none', each: 'each' });
    const kinds = ['route', 'socket-command', 'socket-event', 'queue-handler', 'schedule', 'cli'] as const;
    expect(kinds.map((kind) => undeclaredTenancy(kind, false))).to.deep.equal(['none', 'none', 'none', 'none', 'none', 'none']);
    expect(kinds.map((kind) => undeclaredTenancy(kind, true))).to.deep.equal(['required', 'none', 'none', 'none', 'none', 'none']);
    expect(mountsTenantMiddleware([{ type: 'RequestId' }, { type: 'TenantMiddleware' }])).to.equal(true);
    expect(mountsTenantMiddleware([{ type: 'RequestId' }])).to.equal(false);
    expect(mountsTenantMiddleware(undefined)).to.equal(false);
  });

  it('has no tenancy section when no fragment declares one, whatever entry points they have', () => {
    const app = fragment('app', { models: [model('app', 'Note')], authz: authz({ kind: 'route', id: 'GET /a', access: [], source: src() }) });
    const merged = mergeFragments(app, [fragment('dep')], meta(['dep', 'app']));
    expect(merged).to.not.have.property('tenancy');
    expect(merged.models[0]).to.not.have.property('tenant');
  });

  it('concatenates the sections, dependencies first, and lists the entry points of a fragment without one as having no scope', () => {
    const dep = fragment('dep', { authz: authz({ kind: 'route', id: 'GET /dep', access: [], source: src('dep') }, { kind: 'schedule', id: 'sweep', access: [], source: src('dep') }) });
    const lib = fragment('lib', { tenancy: section({ escapes: [{ kind: 'runAcrossTenants', reason: 'usage rollup', source: src('lib') }], ignores: [{ code: 'TEN002', reason: 'r', source: src('lib') }] }) });
    const app = fragment('app', { tenancy: section({ models: [{ model: 'app:Invoice', tenant: {}, source: src() }], entryPoints: [route('GET /mine', { tenancy: 'required', declared: 'TenantRoute' })] }) });
    const { tenancy } = mergeFragments(app, [dep, lib], meta(['dep', 'lib', 'app']));
    expect(tenancy?.entryPoints).to.deep.equal([
      { kind: 'route', id: 'GET /dep', tenancy: 'none', source: src('dep') },
      { kind: 'schedule', id: 'sweep', tenancy: 'none', source: src('dep') },
      route('GET /mine', { tenancy: 'required', declared: 'TenantRoute' }),
    ]);
    expect(tenancy?.models.map((m) => m.model)).to.deep.equal(['app:Invoice']);
    expect(tenancy?.escapes.map((e) => e.source.package)).to.deep.equal(['lib']);
    expect(tenancy?.ignores.map((i) => i.code)).to.deep.equal(['TEN002']);
  });

  it('requires a tenant on every route that declares nothing when TenantMiddleware is mounted on every route, and then has a section even when no package declares one', () => {
    const dep = fragment('dep', { authz: authz({ kind: 'route', id: 'GET /dep', access: [], source: src('dep') }, { kind: 'socket-command', id: 'chat.send', access: [], source: src('dep') }) });
    const app = fragment('app', { tenancy: section({ entryPoints: [route('GET /a'), route('GET /status', { declared: 'NoTenant' }), { kind: 'schedule', id: 'sweep', tenancy: 'none', source: src() }] }) });
    const mounted = { ...meta(['dep', 'app']), globalRouteMiddlewares: [{ type: 'RequestId' }, { type: 'TenantMiddleware' }] };
    const scopes = (m: Manifest): Array<[string, string]> => (m.tenancy?.entryPoints ?? []).map((e) => [e.id, e.tenancy]);
    expect(scopes(mergeFragments(app, [dep], mounted))).to.deep.equal([['GET /dep', 'required'], ['chat.send', 'none'], ['GET /a', 'required'], ['GET /status', 'none'], ['sweep', 'none']]);
    expect(scopes(mergeFragments(app, [dep], meta(['dep', 'app'])))).to.deep.equal([['GET /dep', 'none'], ['chat.send', 'none'], ['GET /a', 'none'], ['GET /status', 'none'], ['sweep', 'none']]);
    expect(mergeFragments(fragment('app'), [dep], mounted).tenancy).to.deep.equal({
      models: [],
      entryPoints: [{ kind: 'route', id: 'GET /dep', tenancy: 'required', source: src('dep') }, { kind: 'socket-command', id: 'chat.send', tenancy: 'none', source: src('dep') }],
      escapes: [],
      ignores: [],
    });
  });

  it('gives a route that declares nothing no tenancy under a TenantMiddleware mounted with options, whose declaration the build does not record, and still has a section', () => {
    expect(mountsTenantMiddleware([{ type: 'TenantMiddleware', withOptions: true }])).to.equal(false);
    expect(mountsTenantMiddleware([{ type: 'TenantMiddleware' }, { type: 'TenantMiddleware', withOptions: true }])).to.equal(false);
    expect(mountsTenantMiddleware([{ type: 'RouteTiming', withOptions: true }, { type: 'TenantMiddleware' }])).to.equal(true);
    expect(mountsTenantMiddlewareWithOptions([{ type: 'RouteTiming', withOptions: true }, { type: 'TenantMiddleware' }])).to.equal(false);
    expect(mountsTenantMiddlewareWithOptions([{ type: 'TenantMiddleware', withOptions: true }])).to.equal(true);
    expect(mountsTenantMiddlewareWithOptions(undefined)).to.equal(false);
    const dep = fragment('dep', { authz: authz({ kind: 'route', id: 'GET /dep', access: [], source: src('dep') }) });
    const app = fragment('app', { tenancy: section({ entryPoints: [route('GET /a'), route('GET /status', { declared: 'NoTenant' })] }) });
    const optioned = { ...meta(['dep', 'app']), globalRouteMiddlewares: [{ type: 'TenantMiddleware', withOptions: true as const }] };
    const merged = mergeFragments(app, [dep], optioned);
    expect(merged.tenancy?.entryPoints.map((e) => [e.id, e.tenancy])).to.deep.equal([['GET /dep', 'none'], ['GET /a', 'none'], ['GET /status', 'none']]);
    expect(merged.globalRouteMiddlewares).to.deep.equal([{ type: 'TenantMiddleware', withOptions: true }]);
    expect(validateManifest(merged)).to.deep.equal([]);
    expect(mergeFragments(fragment('app'), [dep], optioned).tenancy?.entryPoints).to.deep.equal([{ kind: 'route', id: 'GET /dep', tenancy: 'none', source: src('dep') }]);
  });

  it('keeps an undeclared route that mounts TenantMiddleware itself, or through its controller, at none under the global mount', () => {
    const handMounted = { type: 'TenantMiddleware', options: [{ tenancy: 'none' }] };
    const controllers = [
      controllerEntry({ className: 'Open', routes: [routeEntry('get', '/plain'), routeEntry('get', '/own', { middlewares: [handMounted] })] }),
      controllerEntry({ className: 'Ops', middlewares: [{ type: 'TenantMiddleware', options: [{ tenancy: 'all', reason: 'ops' }] }], routes: [routeEntry('get', '/ops/stats')] }),
    ];
    const ids = ['GET /plain', 'GET /own', 'GET /ops/stats'];
    const mounted = { ...meta(['dep', 'app']), globalRouteMiddlewares: [{ type: 'TenantMiddleware' }] };
    const scopes = (m: Manifest): Array<[string, string]> => (m.tenancy?.entryPoints ?? []).map((e) => [`${e.source.package} ${e.id}`, e.tenancy]);
    const dep = fragment('dep', { controllers, authz: authz(...ids.map((id) => ({ kind: 'route' as const, id, access: [], source: src('dep') }))) });
    const app = fragment('app', { controllers, tenancy: section({ entryPoints: ids.map((id) => route(id)) }) });
    expect(scopes(mergeFragments(app, [dep], mounted))).to.deep.equal([
      ['dep GET /plain', 'required'], ['dep GET /own', 'none'], ['dep GET /ops/stats', 'none'],
      ['app GET /plain', 'required'], ['app GET /own', 'none'], ['app GET /ops/stats', 'none'],
    ]);
  });

  it('records an undeclared entry point that a fragment claims is required as none without the global mount', () => {
    const app = fragment('app', { tenancy: section({ entryPoints: [route('GET /a', { tenancy: 'required' }), { kind: 'queue-handler', id: 'job:Sync', tenancy: 'required', source: src() }] }) });
    expect(mergeFragments(app, [], meta(['app'])).tenancy?.entryPoints.map((e) => e.tenancy)).to.deep.equal(['none', 'none']);
  });

  it('marks a dependency model a tenant model when another package registers it, and keeps what the model itself states', () => {
    const dep = fragment('dep', { models: [model('dep', 'JobModel'), model('dep', 'Own', { isolation: 'schema' }), model('dep', 'Other')] });
    const registered = [{ model: 'dep:JobModel', tenant: { rls: true }, source: src() }, { model: 'dep:Own', tenant: { isolation: 'row' as const }, source: src() }];
    const merged = mergeFragments(fragment('app', { tenancy: section({ models: registered }) }), [dep], meta(['dep', 'app']));
    expect(merged.models.map((m) => [m.id, m.tenant])).to.deep.equal([['dep:JobModel', { rls: true }], ['dep:Own', { isolation: 'schema' }], ['dep:Other', undefined]]);
    expect(validateManifest(merged)).to.deep.equal([]);
  });

  it('covers the tenancy section in the hash', () => {
    const build = (reason: string): Manifest => mergeFragments(fragment('app', { tenancy: section({ escapes: [{ kind: 'runAcrossTenants', reason, source: src() }] }) }), [], meta(['app']));
    expect(hashManifest(build('usage rollup'))).to.not.equal(hashManifest(build('billing export')));
  });
});
