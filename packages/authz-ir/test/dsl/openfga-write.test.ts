import 'mocha';
import { expect } from 'chai';
import { readFileSync, writeFileSync } from 'node:fs';

import { readOpenFga, writeOpenFga } from '../../src/index.js';
import type { PolicyIR } from '../../src/index.js';
import { docsIR } from '../fixtures/docs.js';

const fixture = (name: string): URL => new URL(`../fixtures/${name}`, import.meta.url);

/**
 * `UPDATE_GOLDEN=1 npm test` rewrites the golden files; review the diff before committing. The impact-3-3 files are
 * what the compilers emit for the §3.3 config of the impact summary, not that section's text.
 */
function golden(name: string, actual: string): void {
  if (process.env.UPDATE_GOLDEN === '1') writeFileSync(fixture(name), actual);
  expect(actual).to.equal(readFileSync(fixture(name), 'utf8'));
}

const impact = (): PolicyIR => JSON.parse(readFileSync(fixture('impact-3-3.ir.json'), 'utf8')) as PolicyIR;

describe('writeOpenFga', () => {
  it('writes the docs fixture as OpenFGA schema 1.1 with its conditions', () => {
    const { dsl, warnings } = writeOpenFga(docsIR());
    expect(warnings).to.deep.equal(['doc#publish: caveat not_frozen on a rewrite (OpenFGA conditions sit on type restrictions)']);
    golden('docs.fga', dsl);
  });

  it('writes the impact summary 3.3 policy, $global as global', () => {
    const { dsl, warnings } = writeOpenFga(impact());
    expect(dsl).to.contain('type global # spina:$global\n').and.to.contain('define parent: [global] # spina:ancestor {"via":"$global"}');
    expect(dsl).to.contain('define abac_deny_invoice_update: [user:* with abac_frozen_invoices] # spina:rewrite');
    expect(warnings).to.deep.equal([]);
    golden('impact-3-3.fga', dsl);
  });

  it('refuses what OpenFGA cannot express under strict', () => {
    expect(() => writeOpenFga(docsIR(), { strict: true })).to.throw(/--strict: doc#publish: caveat not_frozen/);
  });

  it('writes a caveat with principalTypes as a stand-in: an OpenFGA condition cannot read companions', () => {
    const ir = docsIR();
    ir.types.doc.permissions.publish = { computed: 'edit' };
    ir.caveats.office_hours = { ...ir.caveats.office_hours, principalTypes: ['user'] };
    const { dsl, warnings } = writeOpenFga(ir);
    expect(warnings).to.deep.equal(["condition office_hours: principalTypes match the principal's companions, which an OpenFGA condition cannot read"]);
    expect(dsl).to.not.contain('condition office_hours(');
    expect(readOpenFga(dsl).caveats.office_hours.principalTypes).to.deep.equal(['user']);
    expect(() => writeOpenFga(ir, { strict: true })).to.throw(/--strict: condition office_hours: principalTypes/);
  });
});
