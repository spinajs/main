import { expect } from 'chai';
import 'mocha';
import type { PolicyIR, Rewrite } from '@spinajs/authz-ir';

import { describeWidening, permissionDiff, releaseSolver } from '../src/index.js';
import type { PermissionDiffRow, SatSolver } from '../src/index.js';
import { z3Solver } from '../src/smt/z3.js';
import { abacIR } from './fixtures/abac.js';
import { invoicesIR } from './fixtures/invoices.js';

const noSolver = { solver: async () => undefined };
const config = { origin: 'config:authz' };

/** The invoice owner may approve too: a monotone widening. */
function ownerApproves(): PolicyIR {
  const ir = invoicesIR();
  ir.types.invoice.permissions.approve = { union: [{ tupleToUserset: { tupleset: 'parent', computed: 'can_invoice_approve' } }, { computed: 'owner' }] };
  return ir;
}

/** A new permission, bound to the accountant's approve relation. */
function withDelete(): PolicyIR {
  const ir = invoicesIR();
  ir.permissions['invoice:delete'] = { type: 'invoice', relation: 'approve', list: false, source: config };
  return ir;
}

/** `abacIR` before the policy that lets everyone read. */
function withoutRead(): PolicyIR {
  const ir = abacIR();
  delete ir.permissions['doc:read'];
  return ir;
}

/** `abacIR` with an owner column on docs, and `read` as the relation that permits `doc:read`. */
function withOwner(read: Rewrite): PolicyIR {
  const ir = abacIR();
  ir.types.doc.relations.owner = { allowed: ['user'], source: { kind: 'column', model: 'Doc', column: 'owner_id' } };
  ir.types.doc.permissions.abac_permit_doc_read = read;
  return ir;
}

/** `invoicesIR` whose `read` also reaches a stored RBAC rule: no cell changes, what everyone may hold does. */
function readsRule(): PolicyIR {
  const ir = invoicesIR();
  ir.types.invoice.permissions.read = { union: [ir.types.invoice.permissions.read, { opaque: 'stored:rbac:authz_rule' }] };
  return ir;
}

const cells = (rows: readonly PermissionDiffRow[]) => rows.map((r) => [r.holder, r.permission, r.before, r.after, r.widening, r.code]);

describe('permissionDiff', () => {
  it('reports nothing for the same policy', async () => {
    expect(await permissionDiff(invoicesIR(), invoicesIR(), noSolver)).to.deep.equal({ rows: [] });
  });

  it('a widened monotone cell carries the exact witness, re-run on the base policy', async () => {
    const { rows } = await permissionDiff(invoicesIR(), ownerApproves(), noSolver);
    expect(cells(rows)).to.deep.equal([
      ['invoice#owner', 'invoice:approve', 'never', 'always', true, 'AZV010'],
      ['invoice#owner', 'invoice:update', 'never', 'conditional', true, 'AZV090'],
    ]);
    expect([rows[0].engine, rows[0].baseOutcome]).to.deep.equal(['exact', 'deny']);
    expect(rows[0].counterexample?.outcome['invoice:approve']).to.equal('allow');
    expect(describeWidening(rows[0])).to.equal('user:u1 with invoice:i1#owner@user:u1 can now invoice:approve invoice:i1');
    expect([rows[1].engine, rows[1].bound, rows[1].counterexample]).to.deep.equal(['bounded', 3, undefined]);
    expect(describeWidening(rows[1])).to.equal('invoice#owner may now invoice:update (conditional); no counterexample: solver unavailable (AZV090)');
  });

  it('a new permission widens every holder that reaches its relation, and the rows are not called the whole change', async () => {
    const { rows, note } = await permissionDiff(invoicesIR(), withDelete(), noSolver);
    expect(note).to.equal("the rows are the cells whose rating changed; a change that keeps a cell's rating is not listed");
    expect(cells(rows)).to.deep.equal([
      ['group#member', 'invoice:delete', 'never', 'always', true, 'AZV010'],
      ['role:accountant@org', 'invoice:delete', 'never', 'always', true, 'AZV010'],
    ]);
    const tuples = (rows[0].counterexample?.tuples ?? []).map((t) => `${t.subject.type}:${t.subject.id}${t.subject.relation === undefined ? '' : `#${t.subject.relation}`}@${t.object.type}:${t.object.id}#${t.relation}`);
    expect(tuples.some((t) => /^group:[^#@]+#member@/.test(t)), tuples.join(', ')).to.equal(true);
    expect(tuples.some((t) => /^user:u1@group:[^#]+#member$/.test(t)), tuples.join(', ')).to.equal(true);
    expect(describeWidening(rows[1])).to.equal('user:u1 with invoice:i1#parent@project:p1, project:p1#parent@org:o1, org:o1#accountant@user:u1 can now invoice:delete invoice:i1');
  });

  it('a narrowing has no counterexample and is not a widening', async () => {
    const { rows } = await permissionDiff(ownerApproves(), invoicesIR(), noSolver);
    expect(cells(rows)).to.deep.equal([
      ['invoice#owner', 'invoice:approve', 'always', 'never', false, undefined],
      ['invoice#owner', 'invoice:update', 'conditional', 'never', false, undefined],
    ]);
  });

  it('an ABAC policy for everyone is a row of its anyone term', async () => {
    const { rows } = await permissionDiff(withoutRead(), abacIR(), noSolver);
    expect(cells(rows)).to.deep.equal([['anyone:doc#abac_permit_doc_read', 'doc:read', 'never', 'always', true, 'AZV010']]);
    expect(describeWidening(rows[0])).to.equal('user:u1 can now doc:read doc:d1');
  });

  it('gives no counterexample when the base policy allows the scenario too', async () => {
    const { rows } = await permissionDiff(withOwner({ intersection: [] }), withOwner({ union: [{ intersection: [] }, { computed: 'owner' }] }), noSolver);
    expect(cells(rows)).to.deep.equal([['doc#owner', 'doc:read', 'never', 'always', true, 'AZV003']]);
    expect([rows[0].engine, rows[0].counterexample, rows[0].baseOutcome]).to.deep.equal(['exact', undefined, 'allow']);
    expect(describeWidening(rows[0])).to.equal('doc#owner may now doc:read (always); no counterexample: the scenario found is allowed by the base policy too (AZV003)');
  });

  it('says so when the policies differ outside the cells', async () => {
    const head = invoicesIR();
    head.caveats.status_is_frozen = { params: { 'resource.status': 'string' }, expr: { attr: 'resource.status', eq: 'locked' } };
    expect(await permissionDiff(invoicesIR(), head, noSolver)).to.deep.equal({ rows: [], note: 'the policies differ, but no holder x permission cell does: the change is outside what the matrix compares' });
  });

  it('a new opaque part a permission reaches is a widening row of its own, though no cell changed', async () => {
    expect(await permissionDiff(invoicesIR(), readsRule(), noSolver)).to.deep.equal({
      rows: [{ holder: 'opaque', permission: 'invoice:read', before: 'never', after: 'conditional', widening: true, code: 'AZV003', note: "the head policy reaches rewrite 'stored:rbac:authz_rule' here, which the analysis cannot see" }],
      note: "the rows are the cells whose rating changed; a change that keeps a cell's rating is not listed",
    });
    expect(await permissionDiff(readsRule(), readsRule(), noSolver)).to.deep.equal({ rows: [] });
  });

  it('lists a new opaque part beside the rows of changed cells', async () => {
    const head = readsRule();
    head.types.invoice.permissions.approve = ownerApproves().types.invoice.permissions.approve;
    const { rows } = await permissionDiff(invoicesIR(), head, noSolver);
    expect(rows.filter((r) => r.holder === 'opaque').map((r) => r.permission)).to.deep.equal(['invoice:read']);
    expect(rows.some((r) => r.holder === 'invoice#owner')).to.equal(true);
  });

  describe('with z3', function () {
    this.timeout(60_000);
    let z3: SatSolver | undefined;

    before(async function () {
      z3 = await z3Solver();
      if (z3 === undefined) {
        console.log('    z3-solver is not installed: the bounded diff rows are skipped');
        this.skip();
      }
    });
    after(() => releaseSolver());

    it('a widened cell with no scenario up to the bound is AZV007, not a proof', async () => {
      const head = invoicesIR();
      head.caveats.never_true = { params: { 'resource.n': 'int' }, expr: { all: [{ attr: 'resource.n', gt: 3 }, { attr: 'resource.n', lt: 4 }] } };
      head.types.invoice.permissions.approve = { union: [{ tupleToUserset: { tupleset: 'parent', computed: 'can_invoice_approve' } }, { caveat: 'never_true', of: { computed: 'owner' } }] };
      const { rows } = await permissionDiff(invoicesIR(), head, { k: 2, solver: () => Promise.resolve(z3) });
      expect(cells(rows)).to.deep.equal([
        ['invoice#owner', 'invoice:approve', 'never', 'conditional', true, 'AZV007'],
        ['invoice#owner', 'invoice:update', 'never', 'conditional', true, 'AZV007'],
      ]);
      expect([rows[0].engine, rows[0].bound, rows[0].note]).to.deep.equal(['bounded', 2, 'no scenario up to k=2']);
    });
  });
});
