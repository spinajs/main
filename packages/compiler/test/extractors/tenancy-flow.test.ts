import { expect } from 'chai';
import { mergeFragments, type ManifestFragment } from '@spinajs/manifest';
import { analyzePackage } from '../../src/index.js';
import { flowTenantEscape, flowUnscopedTenantQuery } from '../../src/doctor/rules/tenancy-reaches.js';

const at = (line: number, col: number) => ({ file: 'src/services.ts', line, col, package: 'tenancy-flow' });

describe('tenancy flow: what the entry points reach', () => {
  let fragment: ManifestFragment;
  before(async () => {
    fragment = await analyzePackage({ tsconfig: 'test/fixtures/tenancy-flow/tsconfig.json', packageRoot: 'test/fixtures/tenancy-flow' });
  });

  it('lists each query on a tenant model outside every tenant scope and each escape, with the entry point and the call path', () => {
    expect(fragment.tenancy?.reaches).to.deep.equal([
      { kind: 'query', entry: { kind: 'route', id: 'GET /invoices/open' }, model: 'Invoice', path: 'InvoicesController.open -> InvoiceService.open (injected)', source: at(7, 12) },
      { kind: 'escape', entry: { kind: 'route', id: 'GET /invoices/everywhere' }, path: 'InvoicesController.everywhere -> InvoiceService.everywhere (injected)', source: at(19, 12) },
      { kind: 'escape', entry: { kind: 'route', id: 'GET /invoices/rollup' }, path: 'InvoicesController.rollup -> InvoiceService.rollup (injected)', source: at(23, 11) },
    ]);
  });

  it('keeps the authz flow coverage of the same pass', () => {
    expect(fragment.authz?.flow.entryPoints).to.equal(6);
  });

  it('lets the doctor decide by the tenancy each entry point has in the merged manifest', () => {
    const ctx = { cwd: '.', fileExists: () => true, fragmentMtime: () => undefined, libMtime: () => undefined };
    const meta = { app: { name: 'tenancy-flow', version: '1.0.0', root: '.', outDir: 'lib' }, packages: [], generatedAt: '2026-01-01T00:00:00.000Z' };
    const plain = mergeFragments(fragment, [], meta);
    expect(flowUnscopedTenantQuery.run(plain, ctx).map((d) => d.message)).to.deep.equal([
      'route GET /invoices/open runs with no tenant scope and reaches a query on tenant model Invoice, which throws TenantRequired; path: InvoicesController.open -> InvoiceService.open (injected)',
    ]);
    expect(flowTenantEscape.run(plain, ctx)).to.deep.equal([]);
    const mounted = mergeFragments(fragment, [], { ...meta, globalRouteMiddlewares: [{ type: 'TenantMiddleware' }] });
    expect(flowUnscopedTenantQuery.run(mounted, ctx)).to.deep.equal([]);
    expect(flowTenantEscape.run(mounted, ctx).map((d) => d.message)).to.deep.equal([
      'route GET /invoices/everywhere runs in one tenant and reaches a call that leaves its scope across tenants; path: InvoicesController.everywhere -> InvoiceService.everywhere (injected)',
      'route GET /invoices/rollup runs in one tenant and reaches a call that leaves its scope across tenants; path: InvoicesController.rollup -> InvoiceService.rollup (injected)',
    ]);
  });
});
