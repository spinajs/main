import 'mocha';
import { expect } from 'chai';
import type { PolicyIR } from '@spinajs/authz-ir';

import { defineAssertions, formatResults, releaseSolver, verifyAssertions } from '../src/index.js';
import type { SatSolver } from '../src/index.js';
import { z3Solver } from '../src/smt/z3.js';
import { invoicesIR } from './fixtures/invoices.js';

/** `invoicesIR` with a `settings` type that lies under no org, read by its viewers. */
function withSettings(): PolicyIR {
  const ir = invoicesIR();
  ir.types.settings = { relations: { viewer: { allowed: ['user'], source: { kind: 'tuples', store: 'authz_rebac_tuple' } } }, permissions: { read: { computed: 'viewer' } } };
  ir.permissions['settings:read'] = { type: 'settings', relation: 'read', list: false, source: { origin: 'test' } };
  return ir;
}

const isolatedOrg = defineAssertions(({ isolated }) => [isolated('org')]);
const NOTE = 'settings:read: no settings lies under org up to k=2, so nothing was searched';

describe('isolated() names what it could not search', function () {
  this.timeout(120_000);
  let z3: SatSolver | undefined;
  const options = { k: 2, solver: () => Promise.resolve(z3) };

  before(async function () {
    z3 = await z3Solver();
    if (z3 === undefined) {
      console.log('    z3-solver is not installed: the vacuous isolated() checks are skipped');
      this.skip();
    }
  });
  after(() => releaseSolver());

  it('a permission whose resource lies under no org holds without a search, and the line says so', async () => {
    const [r] = await verifyAssertions(withSettings(), isolatedOrg, options);
    expect(r.verdict).to.deep.include({ result: 'holds', engine: 'bounded', bound: 2, message: NOTE });
    expect(formatResults([r], 'text')[0]).to.match(/holds only up to k=2 \(not proven\); settings:read: no settings lies under org up to k=2, so nothing was searched$/);
  });

  it('names the unsearched permissions once per resource type', async () => {
    const ir = withSettings();
    ir.permissions['settings:update'] = { type: 'settings', relation: 'read', list: false, source: { origin: 'test' } };
    ir.types.audit = { relations: { viewer: { allowed: ['user'], source: { kind: 'tuples', store: 'authz_rebac_tuple' } } }, permissions: { read: { computed: 'viewer' } } };
    ir.permissions['audit:read'] = { type: 'audit', relation: 'read', list: false, source: { origin: 'test' } };
    ir.permissions['config:read'] = { type: 'settings', relation: 'read', list: false, source: { origin: 'test' } };
    const [r] = await verifyAssertions(ir, isolatedOrg, options);
    expect(formatResults([r], 'text')[0]).to.equal(
      'warn AZV007 isolated(org)  holds only up to k=2 (not proven); audit:read: no audit lies under org up to k=2, so nothing was searched; config:read, settings:read, settings:update: no settings lies under org up to k=2, so nothing was searched',
    );
  });

  it('keeps the reason of an undecided permission beside one it could not search', async () => {
    const ir = withSettings();
    ir.caveats.archived = { params: {}, expr: { attr: 'resource.archivedAt', null: false } };
    ir.types.invoice.permissions.approve = { caveat: 'archived', of: ir.types.invoice.permissions.approve };
    const [r] = await verifyAssertions(ir, isolatedOrg, options);
    expect([r.verdict.result, r.verdict.message]).to.deep.equal(['unknown', 'a null test on resource.archivedAt is not modelled: the encoding gives every attribute a value']);
  });

  it('names nothing where every permission lies under an org', async () => {
    const [r] = await verifyAssertions(invoicesIR(), isolatedOrg, options);
    expect([r.verdict.result, r.verdict.message]).to.deep.equal(['holds', undefined]);
  });

  it('keeps the note of every view of a permission bound to several types', async () => {
    const ir = withSettings();
    ir.types.audit = { relations: { viewer: { allowed: ['user'], source: { kind: 'tuples', store: 'authz_rebac_tuple' } } }, permissions: { read: { computed: 'viewer' } } };
    ir.permissions['settings:read'] = { ...ir.permissions['settings:read'], also: { audit: 'read' } };
    const [r] = await verifyAssertions(ir, isolatedOrg, options);
    expect(r.verdict.result).to.equal('holds');
    expect(r.verdict.message).to.include('no audit lies under org').and.to.include('no settings lies under org');
  });
});
