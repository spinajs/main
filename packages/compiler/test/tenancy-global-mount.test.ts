import 'mocha';
import { expect } from 'chai';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { mergeFragments, type Manifest, type ManifestFragment, type MergeMeta } from '@spinajs/manifest';
import { analyzePackage } from '../src/analyze-package.js';
import { buildAppManifest } from '../src/build-app.js';
import type { DoctorContext } from '../src/doctor/rule.js';
import { globalTenantMountOptions, tenancyUndeclared } from '../src/doctor/rules/tenancy.js';
import { flowTenantEscape, flowUnscopedTenantQuery } from '../src/doctor/rules/tenancy-reaches.js';
import { globalRouteMiddlewaresOf } from '../src/extractors/policies.js';

const OUT_DIR = 'test/fixtures/.tmp-tenant-mount';
const SECRET = 'tok_8f2b-never-in-a-manifest';
const APP = { tsconfig: 'test/fixtures/tenancy-flow/tsconfig.json', appRoot: 'test/fixtures/tenancy-flow', schemaDerivation: false };
const ROUTES = ['open', 'countries', 'scoped', 'everywhere', 'rollup', 'each'].map((r) => `GET /invoices/${r}`);
const ctx: DoctorContext = { cwd: '.', fileExists: () => true, fragmentMtime: () => undefined, libMtime: () => undefined };
const OPTIONED = [{ service: 'TenantMiddleware', options: [{ tenancy: 'all', reason: 'back office', apiKey: SECRET }] }];
const PLAIN = [['TenantMiddleware'], [{ service: 'TenantMiddleware' }], [{ service: 'TenantMiddleware', options: [] }]];
const DELETE_REQUIRED = "if the options are [{ tenancy: 'required' }], delete them: required is the constructor default, so the run time does not change";
const undeclared = (id: string): string =>
  `route ${id} declares no tenancy while the app has tenant models, and TenantMiddleware in http.routes.middlewares has options the build does not record, so the manifest cannot show its tenant scope: declare it with @TenantRoute(), @NoTenant() or @AllTenants(reason), or, ${DELETE_REQUIRED}`;
const flagged = (i: number): string =>
  `TenantMiddleware in http.routes.middlewares has options (globalRouteMiddlewares[${i}] of the manifest), which the build does not record: every route that declares nothing, a dependency's included, has no tenancy in the manifest, and TEN004 reports the app's own; this mount may leave the tenant scope. Mount it without options or declare the routes; ${DELETE_REQUIRED}. spinajs doctor --config names the tenancy they declare`;

/** An app whose only route declares its tenancy, so that every undeclared route of the merge is a dependency's. */
const SHOP: ManifestFragment = {
  manifestVersion: 2,
  package: { name: 'shop', version: '1.0.0', entry: 'lib/index.js', outDir: 'lib' },
  services: [], values: [], controllers: [], socketControllers: [], socketContracts: [],
  configModules: [], configUsages: [], models: [], migrations: [], schedules: [], commands: [], queueMessages: [], schemas: {}, diagnostics: [],
  tenancy: { models: [], entryPoints: [{ kind: 'route', id: 'GET /orders', tenancy: 'required', declared: 'TenantRoute', source: { file: 'src/orders.ts', line: 4, col: 3, package: 'shop' } }], escapes: [], ignores: [] },
};
const shopMeta = (config: unknown): MergeMeta => ({
  app: { name: 'shop', version: '1.0.0', root: '.', outDir: 'lib' },
  packages: [{ name: 'tenancy-flow', version: '0.0.0', entry: 'lib/index.js', outDir: 'lib', fragment: 'node_modules/tenancy-flow/lib/manifest.fragment.json' }],
  generatedAt: '2026-11-26T00:00:00.000Z',
  globalRouteMiddlewares: globalRouteMiddlewaresOf(config),
});

async function build(name: string, globalRouteMiddlewares: unknown): Promise<{ manifest: Manifest; text: string }> {
  const out = `${OUT_DIR}/${name}.manifest.json`;
  const { manifest } = await buildAppManifest({ ...APP, out, globalRouteMiddlewares });
  return { manifest, text: readFileSync(out, 'utf8') };
}

describe('a global TenantMiddleware mounted with options', () => {
  before(() => mkdirSync(OUT_DIR, { recursive: true }));
  after(() => rmSync(OUT_DIR, { recursive: true, force: true }));

  it('records only that the mount has options, never a value of them', async () => {
    const { manifest, text } = await build('optioned', OPTIONED);
    expect(manifest.globalRouteMiddlewares).to.deep.equal([{ type: 'TenantMiddleware', withOptions: true }]);
    expect(text).to.not.include(SECRET);
    expect(text).to.not.include('apiKey');
    expect(text).to.not.include('back office');
  }).timeout(180_000);

  it('leaves every route that declares nothing without tenancy, so TEN004 reports each, TEN010 the query one reaches and TEN009 the mount, without --config', async () => {
    const { manifest } = await build('optioned', OPTIONED);
    expect(manifest.tenancy?.entryPoints.map((e) => [e.id, e.tenancy])).to.deep.equal(ROUTES.map((id) => [id, 'none']));
    expect(tenancyUndeclared.run(manifest, ctx).map((d) => d.message)).to.have.members(ROUTES.map(undeclared));
    expect(flowUnscopedTenantQuery.run(manifest, ctx).map((d) => [d.message, d.source])).to.deep.equal([
      [
        'route GET /invoices/open has no tenant scope the manifest can show (TenantMiddleware in http.routes.middlewares has options the build does not record) and reaches a query on tenant model Invoice; path: InvoicesController.open -> InvoiceService.open (injected)',
        { file: 'src/services.ts', line: 7, col: 12, package: 'tenancy-flow' },
      ],
    ]);
    expect(flowTenantEscape.run(manifest, ctx)).to.deep.equal([]);
    expect(globalTenantMountOptions.run(manifest, ctx).map((d) => [d.code, d.message])).to.deep.equal([['TEN009', flagged(0)]]);
  }).timeout(180_000);

  it('keeps a mount without options as it was: every route that declares nothing requires a tenant, and nothing is reported', async () => {
    for (const config of PLAIN) {
      const { manifest } = await build('plain', config);
      expect(manifest.globalRouteMiddlewares).to.deep.equal([{ type: 'TenantMiddleware' }]);
      expect(manifest.tenancy?.entryPoints.map((e) => e.tenancy)).to.deep.equal(ROUTES.map(() => 'required'));
      expect(tenancyUndeclared.run(manifest, ctx)).to.deep.equal([]);
      expect(flowUnscopedTenantQuery.run(manifest, ctx)).to.deep.equal([]);
      expect(globalTenantMountOptions.run(manifest, ctx)).to.deep.equal([]);
    }
  }).timeout(180_000);

  it('reports the mount once without --config when only a dependency has routes that declare nothing, and nothing for a mount without options', async () => {
    const dep = await analyzePackage({ tsconfig: APP.tsconfig, packageRoot: APP.appRoot, schemaDerivation: false });
    const optioned = mergeFragments(SHOP, [dep], shopMeta(OPTIONED));
    expect(optioned.tenancy?.entryPoints.map((e) => [e.id, e.tenancy])).to.deep.equal([...ROUTES.map((id) => [id, 'none']), ['GET /orders', 'required']]);
    expect(tenancyUndeclared.run(optioned, ctx)).to.deep.equal([]);
    expect(flowUnscopedTenantQuery.run(optioned, ctx)).to.deep.equal([]);
    expect(globalTenantMountOptions.run(optioned, ctx).map((d) => [d.code, d.message])).to.deep.equal([['TEN009', flagged(0)]]);

    // What the parent branch records for each of the three configurations (factory-middlewares.test.ts there).
    const before = JSON.stringify(mergeFragments(SHOP, [dep], { ...shopMeta(undefined), globalRouteMiddlewares: [{ type: 'TenantMiddleware' }] }));
    for (const config of PLAIN) {
      const plain = mergeFragments(SHOP, [dep], shopMeta(config));
      expect(JSON.stringify(plain)).to.equal(before);
      expect(plain.tenancy?.entryPoints.map((e) => e.tenancy)).to.deep.equal([...ROUTES.map(() => 'required'), 'required']);
      for (const rule of [tenancyUndeclared, globalTenantMountOptions, flowUnscopedTenantQuery, flowTenantEscape]) expect(rule.run(plain, ctx), rule.code).to.deep.equal([]);
    }
  }).timeout(180_000);
});
