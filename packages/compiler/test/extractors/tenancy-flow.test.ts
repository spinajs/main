import { expect } from 'chai';
import type { ManifestFragment } from '@spinajs/manifest';
import { analyzePackage } from '../../src/index.js';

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
});
