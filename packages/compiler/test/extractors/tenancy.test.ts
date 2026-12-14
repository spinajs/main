import { expect } from 'chai';
import { mergeFragments, type ControllerEntry, type Manifest, type ManifestFragment, type MiddlewareRef, type RouteEntry } from '@spinajs/manifest';
import ts from 'typescript';
import { analyzePackage } from '../../src/analyze-package.js';
import { createContext } from '../../src/context.js';
import { createProgramFromTsconfig } from '../../src/program.js';
import { programDeclares } from '../../src/extractors/decorator-origin.js';
import { isDeclaredIn } from '../../src/schema/framework-members.js';
import { escapesIn } from '../../src/extractors/tenancy-escapes.js';
import { tenantModelsOf } from '../../src/extractors/tenant-models.js';
import { tenancySectionOf } from '../../src/extractors/tenancy.js';
import { flowPassOf } from '../../src/extractors/authz-flow.js';

const analyzed = new Map<string, Promise<ManifestFragment>>();

function fixture(name: string): Promise<ManifestFragment> {
  let fragment = analyzed.get(name);
  if (!fragment) {
    fragment = analyzePackage({ tsconfig: `test/fixtures/${name}/tsconfig.json`, packageRoot: `test/fixtures/${name}` });
    analyzed.set(name, fragment);
  }
  return fragment;
}

describe('tenant models', () => {
  let fragment: ManifestFragment;
  before(async () => {
    fragment = await fixture('tenancy-pkg');
  });

  it('marks a model by its own @Tenant, its nearest tenant base class, a literal registerTenantModel call or the fragment of a dependency', () => {
    expect(fragment.models.map((m) => [m.className, m.tenant])).to.deep.equal([
      ['CastAs', {}],
      ['CastParen', {}],
      ['CastSatisfies', {}],
      ['CastNonNull', {}],
      ['Fake', undefined],
      ['Ledger', { isolation: 'schema', column: false }],
      ['Invoice', {}],
      ['Payment', { column: 'org_id', rls: true }],
      ['Country', undefined],
      ['Audit', { isolation: 'row' }],
      ['Receipt', { column: 'org_id' }],
      ['Branch', { column: 'branch_id' }],
      ['Vault', { isolation: 'schema' }],
      ['Note', { rls: false }],
    ]);
  });

  it('gives no member to a model whose decorator of the same name another package declares', () => {
    expect(fragment.models.find((m) => m.className === 'Fake')).to.not.have.property('tenant');
    expect(fragment.models.find((m) => m.className === 'Country')).to.not.have.property('tenant');
  });

  it('gives no model of a package without tenancy the member', async () => {
    const plain = await fixture('authz-pkg');
    expect(plain.models).to.have.length(3);
    expect(plain.models.filter((m) => 'tenant' in m)).to.deep.equal([]);
  });

  it('reads a class registered through a cast, parentheses, satisfies or a non-null assertion, and warns nothing for it', () => {
    expect(fragment.models.filter((m) => m.className.startsWith('Cast')).map((m) => [m.className, m.tenant])).to.deep.equal([
      ['CastAs', {}],
      ['CastParen', {}],
      ['CastSatisfies', {}],
      ['CastNonNull', {}],
    ]);
    expect(fragment.diagnostics.filter((d) => d.code === 'TEN016').map((d) => d.source?.file)).to.deep.equal(['src/loop.ts']);
  });

  it('warns TEN016 at a registerTenantModel call whose argument names no class, and registers nothing for it', () => {
    expect(fragment.diagnostics.filter((d) => d.code === 'TEN016')).to.deep.equal([
      {
        code: 'TEN016',
        severity: 'warning',
        message: 'registerTenantModel() is called with an argument that names no class, so the build cannot tell which model it makes a tenant model: the manifest does not list it and no tenancy rule checks it. Call registerTenantModel once per class, with the class',
        source: { file: 'src/loop.ts', line: 4, col: 51, package: 'tenancy-pkg' },
      },
    ]);
  });
});

describe('tenancy entry points', () => {
  let fragment: ManifestFragment;
  let tenancy: NonNullable<ManifestFragment['tenancy']>;
  before(async () => {
    fragment = await fixture('tenancy-pkg');
    tenancy = fragment.tenancy!;
  });

  const entry = (id: string) => tenancy.entryPoints.find((e) => e.id === id);

  it('lists the tenant models of the package with where each is declared, then a model of another package it registers, from its declarations or its sources', () => {
    expect(tenancy.models.map((m) => [m.model, m.tenant, m.source.line])).to.deep.equal([
      ['tenancy-pkg:CastAs', {}, 24],
      ['tenancy-pkg:CastParen', {}, 25],
      ['tenancy-pkg:CastSatisfies', {}, 26],
      ['tenancy-pkg:CastNonNull', {}, 27],
      ['tenancy-pkg:Ledger', { isolation: 'schema', column: false }, 6],
      ['tenancy-pkg:Invoice', {}, 14],
      ['tenancy-pkg:Payment', { column: 'org_id', rls: true }, 22],
      ['tenancy-pkg:Audit', { isolation: 'row' }, 43],
      ['tenancy-pkg:Receipt', { column: 'org_id' }, 40],
      ['tenancy-pkg:Branch', { column: 'branch_id' }, 7],
      ['tenancy-pkg:Vault', { isolation: 'schema' }, 13],
      ['tenancy-pkg:Note', { rls: false }, 24],
      ['ledger-src:Entry', { column: 'book_id' }, 4],
      ['@spinajs/queue:JobModel', {}, 44],
    ]);
    expect(tenancy.models.map((m) => m.model), 'a registered class of the package that is no model').to.not.include('tenancy-pkg:Stamped');
  });

  it('reads @Tenant and registerTenantModel under an import alias and a namespace import, and skips a local registerTenantModel', () => {
    expect(tenancy.models.filter((m) => m.source.file === 'src/resolved.ts').map((m) => m.model)).to.deep.equal(['tenancy-pkg:Branch', 'tenancy-pkg:Vault', 'tenancy-pkg:Note']);
    expect(tenancy.models.map((m) => m.model)).to.not.include('tenancy-pkg:Country');
  });

  it('reads TenantRoute, NoTenant and AllTenants on a route, under an import alias too', () => {
    expect(entry('GET /invoices/mine')).to.deep.include({ kind: 'route', tenancy: 'required', declared: 'TenantRoute' });
    expect(entry('GET /invoices/aliased')).to.deep.include({ tenancy: 'required', declared: 'TenantRoute' });
    expect(entry('GET /invoices/status')).to.deep.include({ tenancy: 'none', declared: 'NoTenant' });
    expect(entry('POST /invoices/report')).to.deep.include({ tenancy: 'all', declared: 'AllTenants', reason: 'monthly revenue report' });
  });

  it('reads the route decorators through a namespace import', () => {
    expect(entry('GET /resolved/scoped')).to.deep.include({ tenancy: 'required', declared: 'TenantRoute' });
    expect(entry('GET /resolved/all')).to.deep.include({ tenancy: 'all', declared: 'AllTenants', reason: 'namespace import' });
  });

  it('records an @AllTenants reason that is no string literal as missing', () => {
    expect(entry('POST /invoices/dynamic')).to.deep.include({ tenancy: 'all', declared: 'AllTenants' });
    expect(entry('POST /invoices/dynamic')).to.not.have.property('reason');
  });

  it('takes the nearest class of the controller chain when the route declares nothing; the route wins, also when a base class declares it', () => {
    expect(entry('GET /admin/tenants')).to.deep.include({ tenancy: 'all', declared: 'AllTenants', reason: 'operator console' });
    expect(entry('GET /admin/me')).to.deep.include({ tenancy: 'required', declared: 'TenantRoute' });
    expect(entry('GET /admin/me')).to.not.have.property('reason');
    expect(entry('GET /admin/health')).to.deep.include({ tenancy: 'none', declared: 'NoTenant' });
  });

  it('stops at a closer hand-written TenantMiddleware mount, which declares nothing, before a class-level decorator', () => {
    expect(entry('GET /guarded/open')).to.deep.include({ tenancy: 'none' });
    expect(entry('GET /guarded/open')).to.not.have.property('declared');
    expect(entry('GET /guarded/scoped')).to.deep.include({ tenancy: 'required', declared: 'TenantRoute' });
  });

  it("stops at a subclass's hand-written mount, on the class or on a redeclared method, before its base's decorator", () => {
    for (const id of ['GET /unscoped/kept', 'GET /redeclared/method']) {
      expect(entry(id), id).to.deep.include({ tenancy: 'none' });
      expect(entry(id), id).to.not.have.property('declared');
    }
    expect(entry('GET /unscoped/method'), 'a base method decorator is nearer than a subclass class mount').to.deep.include({ tenancy: 'required', declared: 'TenantRoute' });
    expect(entry('GET /redeclared/kept')).to.deep.include({ tenancy: 'required', declared: 'TenantRoute' });
  });

  it('takes a hand-written mount of TenantMiddleware imported under an alias for one', () => {
    expect(entry('GET /guard/open')).to.deep.include({ tenancy: 'none' });
    expect(entry('GET /guard/open')).to.not.have.property('declared');
  });

  it('takes no hand mount from a class named TenantMiddleware that the tenancy package does not declare', () => {
    expect(entry('GET /foreign-mount/open')).to.deep.include({ tenancy: 'required', declared: 'TenantRoute' });
  });

  it('gives an entry point that declares nothing no scope, whatever its kind', () => {
    const undeclared = [
      ['GET /invoices/:id', 'route'],
      ['GET /lookalike/open', 'route'],
      ['GET /lookalike/scoped', 'route'],
      ['GET /lookalike/all', 'route'],
      ['GET /ops/ping', 'route'],
      ['GET /ops/stats', 'route'],
      ['billing.totals', 'socket-command'],
      ['job:Notify', 'queue-handler'],
      ['job:Rebalance', 'queue-handler'],
      ['job:Reindex', 'queue-handler'],
      ['heartbeat', 'schedule'],
      ['billing:sync', 'cli'],
    ];
    for (const [id, kind] of undeclared) {
      expect(entry(id), id).to.deep.include({ kind, tenancy: 'none' });
      expect(entry(id), id).to.not.have.property('declared');
    }
  });

  it('records the TenantMiddleware the three decorators mount among the middlewares of the route, with the decorator arguments', () => {
    const routes = fragment.controllers.find((c) => c.className === 'InvoicesController')!.routes;
    const mounted = (handler: string) => routes.find((r) => r.handler === handler)!.middlewares;
    expect(mounted('mine')).to.deep.equal([{ type: 'TenantMiddleware', decoratorArgs: [] }]);
    expect(mounted('aliased')).to.deep.equal([{ type: 'TenantMiddleware', decoratorArgs: [] }]);
    expect(mounted('status')).to.deep.equal([{ type: 'TenantMiddleware', decoratorArgs: [] }]);
    expect(mounted('report')).to.deep.equal([{ type: 'TenantMiddleware', decoratorArgs: ['monthly revenue report'] }]);
    expect(mounted('dynamic')).to.deep.equal([{ type: 'TenantMiddleware' }]);
    expect(mounted('get')).to.deep.equal([]);
    expect(fragment.controllers.find((c) => c.className === 'LookalikeController')!.routes.flatMap((r) => r.middlewares)).to.deep.equal([]);
  });

  it('maps the tenancy option of @Job and @Schedule', () => {
    expect(entry('job:SendInvoice')).to.deep.include({ kind: 'queue-handler', tenancy: 'required', declared: 'required' });
    expect(entry('job:Recount')).to.deep.include({ tenancy: 'none', declared: 'carry' });
    expect(entry('job:Purge')).to.deep.include({ tenancy: 'none', declared: 'none' });
    expect(entry('close-day')).to.deep.include({ kind: 'schedule', tenancy: 'each', declared: 'each' });
    expect(entry('vacuum')).to.deep.include({ tenancy: 'none', declared: 'none' });
  });

  it('reads the @Job tenancy option as the options object evaluates: from a constant, and overridden by a later spread', () => {
    expect(entry('job:Settle')).to.deep.include({ tenancy: 'required', declared: 'required' });
    expect(entry('job:Archive')).to.deep.include({ tenancy: 'none', declared: 'none' });
  });

  it('notes a @Job option that is no literal once, tenancy or access', () => {
    const notes = fragment.diagnostics.filter((d) => d.code === 'CMP001' && d.source?.file === 'src/dynamic-job.ts');
    expect(notes.map((d) => [d.message, d.source?.line])).to.deep.equal([
      ['non-literal decorator argument: tenancyMode()', 5],
      ['non-literal decorator argument: perms()', 10],
    ]);
  });

  it('lists every entry point of the package under the kind, id and source the authz section gives it', () => {
    const key = (e: { kind: string; id: string; source: { file: string; line: number } }): string => `${e.kind} ${e.id} ${e.source.file}:${e.source.line}`;
    expect(tenancy.entryPoints.map(key)).to.deep.equal(fragment.authz!.entryPoints.map(key));
    expect(tenancy.entryPoints).to.have.length(38);
  });

  it('writes no section for a package that declares no tenancy', async () => {
    const plain = await fixture('authz-pkg');
    expect(plain.authz?.entryPoints).to.not.be.empty;
    expect(plain).to.not.have.property('tenancy');
  });
});

describe('tenancy entry points under the global TenantMiddleware mount', () => {
  let fragment: ManifestFragment;
  let merged: Manifest;
  before(async () => {
    fragment = await fixture('tenancy-pkg');
    const app = { name: 'tenancy-pkg', version: '1.0.0', root: '.', outDir: fragment.package.outDir };
    merged = mergeFragments(fragment, [], { app, packages: [], generatedAt: '2026-11-17T00:00:00.000Z', globalRouteMiddlewares: [{ type: 'TenantMiddleware' }] });
  });

  const scope = (id: string): string | undefined => merged.tenancy!.entryPoints.find((e) => e.id === id)?.tenancy;

  it('pairs every route whose nearest TenantMiddleware mount a decorator made with a declared entry, which the merge keeps', () => {
    // The route's own mounts come before its controller's, and a subclass's after its base's; no fixture node carries two.
    // A hand-written @Middleware(TenantMiddleware, ...) records `options`; a decorator does not.
    const isTenant = (m: MiddlewareRef): boolean => m.type === 'TenantMiddleware';
    const nearest = (c: ControllerEntry, r: RouteEntry): MiddlewareRef | undefined => r.middlewares.findLast(isTenant) ?? c.middlewares.findLast(isTenant);
    const byDecorator = (m: MiddlewareRef | undefined): boolean => m !== undefined && !('options' in m);
    const mounting = fragment.controllers.flatMap((c) => c.routes.filter((r) => byDecorator(nearest(c, r))));
    const ids = mounting.map((r) => `${r.method.toUpperCase()} ${r.fullPath}`);
    expect(ids).to.have.members(['GET /invoices/mine', 'GET /invoices/aliased', 'GET /invoices/status', 'POST /invoices/report', 'POST /invoices/dynamic', 'GET /admin/tenants', 'GET /admin/me', 'GET /admin/health', 'GET /guarded/scoped', 'GET /resolved/scoped', 'GET /resolved/all', 'GET /unscoped/method', 'GET /redeclared/kept']);
    expect(ids.map((id) => fragment.tenancy!.entryPoints.find((e) => e.id === id)?.declared)).to.not.include(undefined);
    expect(ids.map((id) => [id, scope(id)])).to.have.deep.members([
      ['GET /invoices/mine', 'required'],
      ['GET /invoices/aliased', 'required'],
      ['GET /invoices/status', 'none'],
      ['POST /invoices/report', 'all'],
      ['POST /invoices/dynamic', 'all'],
      ['GET /admin/tenants', 'all'],
      ['GET /admin/me', 'required'],
      ['GET /admin/health', 'none'],
      ['GET /guarded/scoped', 'required'],
      ['GET /resolved/scoped', 'required'],
      ['GET /resolved/all', 'all'],
      ['GET /unscoped/method', 'required'],
      ['GET /redeclared/kept', 'required'],
    ]);
  });

  it('requires a tenant on a plain undeclared route and keeps one with a closer hand-written TenantMiddleware mount at none', () => {
    expect(fragment.controllers.find((c) => c.className === 'OpsController')!.middlewares).to.deep.equal([{ type: 'TenantMiddleware', options: [{ tenancy: 'none' }] }]);
    expect(['GET /invoices/:id', 'GET /lookalike/open', 'GET /ops/ping', 'GET /ops/stats', 'GET /guarded/open', 'GET /unscoped/kept', 'GET /redeclared/method'].map(scope)).to.deep.equal(['required', 'required', 'none', 'none', 'none', 'none', 'none']);
  });

  it('records a hand mount of TenantMiddleware under an import alias by its declared name, so the merge keeps the route at none', () => {
    expect(fragment.controllers.find((c) => c.className === 'GuardOnlyController')!.routes[0].middlewares).to.deep.equal([{ type: 'TenantMiddleware', options: [{ tenancy: 'none' }] }]);
    expect(['GET /guard/open', 'GET /guard-only/open'].map(scope)).to.deep.equal(['none', 'none']);
  });
});

describe('tenancy escapes and ignores', () => {
  let tenancy: NonNullable<ManifestFragment['tenancy']>;
  before(async () => {
    tenancy = (await fixture('tenancy-pkg')).tenancy!;
  });

  it('lists every acrossTenants and runAcrossTenants call with its literal reason and the model of the builder, through an alias and a namespace import too', () => {
    expect(tenancy.escapes.map((e) => [e.kind, e.reason, e.model])).to.deep.equal([
      ['acrossTenants', 'nightly dunning report', 'Invoice'],
      ['acrossTenants', undefined, 'Payment'],
      ['runAcrossTenants', 'usage rollup', undefined],
      ['runAcrossTenants', 'an alias still counts', undefined],
      ['runAcrossTenants', 'plain template', undefined],
      ['runAcrossTenants', undefined, undefined],
      ['runAcrossTenants', undefined, undefined],
      ['runAcrossTenants', undefined, undefined],
      ['runAcrossTenants', undefined, undefined],
      ['runAcrossTenants', undefined, undefined],
      ['acrossTenants', 'relinks the lines of every tenant', undefined],
      ['mark', undefined, undefined],
      ['mark', undefined, undefined],
    ]);
  });

  it('leaves the member out when the reason is a call, a constant, a template with substitutions, a concatenation or blank', () => {
    expect(tenancy.escapes.filter((e) => !('reason' in e)).map((e) => e.kind)).to.deep.equal(['acrossTenants', ...Array<string>(5).fill('runAcrossTenants'), 'mark', 'mark']);
  });

  it('skips a method and a function of the same name that the tenancy packages do not declare', () => {
    expect(tenancy.escapes.filter((e) => e.kind !== 'mark').map((e) => e.source.file).filter((file) => file !== 'src/escapes.ts')).to.deep.equal([]);
  });

  it('points an acrossTenants escape at the method name, where an ignore comment goes', () => {
    expect(tenancy.escapes[0].source).to.deep.equal({ file: 'src/escapes.ts', line: 8, col: 25, package: 'tenancy-pkg' });
  });

  it('lists an acrossTenants in the callback of a relation sync(), whose statement names no model', () => {
    const escape = tenancy.escapes.find((e) => e.reason === 'relinks the lines of every tenant');
    expect(escape).to.deep.equal({ kind: 'acrossTenants', reason: 'relinks the lines of every tenant', source: { file: 'src/escapes.ts', line: 35, col: 10, package: 'tenancy-pkg' } });
  });

  it('records a hand-written across-tenants mark, by its symbol key or by the Context member tenancy-orm declares, and not a read of it', () => {
    expect(tenancy.escapes.filter((e) => e.kind === 'mark').map((e) => e.source)).to.deep.equal([
      { file: 'src/marks.ts', line: 3, col: 16, package: 'tenancy-pkg' },
      { file: 'src/marks.ts', line: 11, col: 17, package: 'tenancy-pkg' },
    ]);
  });

  it('records no mark in @spinajs/tenancy-orm, which owns it', () => {
    const loaded = createProgramFromTsconfig('test/fixtures/tenancy-pkg/tsconfig.json');
    const owner = createContext(loaded, '@spinajs/tenancy-orm', 'test/fixtures/tenancy-pkg');
    expect(escapesIn(loaded.sourceFiles, owner).filter((e) => e.kind === 'mark')).to.deep.equal([]);
  });

  it('records spinajs-tenancy-ignore comments; one without a reason takes none from the next line', () => {
    expect(tenancy.ignores).to.deep.equal([{ code: 'TEN002', reason: 'the usage export reads every tenant on purpose', source: { file: 'src/ignored.ts', line: 1, col: 1, package: 'tenancy-pkg' } }]);
  });

  it('reads a tenancy ignore marker only where it starts a // comment', () => {
    expect(tenancy.ignores.filter((i) => i.source.file === 'src/quoted-marker.ts')).to.deep.equal([]);
  });
});

describe('tenancy walks of a program without a tenancy package', () => {
  const lookups = async (name: string): Promise<number> => {
    const { controllers, authz } = await fixture(name);
    const loaded = createProgramFromTsconfig(`test/fixtures/${name}/tsconfig.json`);
    const ctx = createContext(loaded, name, `test/fixtures/${name}`);
    let count = 0;
    const getSymbolAtLocation = (node: ts.Node): ts.Symbol | undefined => {
      count++;
      return ctx.checker.getSymbolAtLocation(node);
    };
    const spied = { ...ctx, checker: { ...ctx.checker, getSymbolAtLocation } };
    escapesIn(loaded.sourceFiles, spied);
    tenantModelsOf(spied, loaded.sourceFiles, []);
    tenancySectionOf(spied, loaded.sourceFiles, { controllers, schedules: [], queueMessages: [], authz, models: [] });
    return count;
  };

  it('resolve no call, decorator or registration', async () => {
    expect(await lookups('authz-pkg')).to.equal(0);
    expect(await lookups('tenancy-pkg')).to.be.greaterThan(0);
  });

  it('run the flow pass only for a package that declares tenancy', async () => {
    const passes = async (name: string): Promise<number> => {
      const { controllers, authz } = await fixture(name);
      const loaded = createProgramFromTsconfig(`test/fixtures/${name}/tsconfig.json`);
      const ctx = createContext(loaded, name, `test/fixtures/${name}`);
      let count = 0;
      const flow = () => {
        count++;
        return flowPassOf(ctx, loaded.sourceFiles, authz?.entryPoints ?? [], { controllers, socketControllers: [] });
      };
      tenancySectionOf(ctx, loaded.sourceFiles, { controllers, schedules: [], queueMessages: [], authz, models: [], flow });
      return count;
    };
    expect(await passes('authz-pkg')).to.equal(0);
    expect(await passes('tenancy-pkg')).to.equal(1);
  });

  it('count a package whose files sit under a nameless nested package.json, as isDeclaredIn does, and read its decorators', async () => {
    const program = ts.createProgram(['test/fixtures/nested-marker/vendor/tenancy-http/esm/index.d.ts'], { noLib: true, types: [] });
    const [file] = program.getSourceFiles();
    expect(isDeclaredIn(file, '@spinajs/tenancy-http')).to.equal(true);
    expect(programDeclares(program, '@spinajs/tenancy-http')).to.equal(true);
    const nested = await fixture('nested-marker');
    expect(nested.tenancy?.entryPoints.find((e) => e.id === 'GET /nested/scoped')).to.deep.include({ tenancy: 'required', declared: 'TenantRoute' });
  });
});
