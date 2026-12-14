import 'mocha';
import { expect } from 'chai';

import type { PolicyIR } from '@spinajs/authz-ir';
import { defineAssertions, releaseSolver, verifyAssertion } from '../src/index.js';
import type { SatSolver } from '../src/index.js';
import { z3Solver } from '../src/smt/z3.js';

/** Files readable by a role at `$global` or through the file ACL relation `viewer`. */
function filesIR(): PolicyIR {
  return {
    version: 1,
    types: {
      $global: { relations: { admin: { allowed: ['user'], source: { kind: 'tuples', store: 'authz_assignment' } } }, permissions: {} },
      file: {
        relations: {
          parent: { allowed: ['$global'], source: { kind: 'ancestor', via: '$global' } },
          viewer: { allowed: ['user', 'user:*'], source: { kind: 'resolver', type: 'file', relation: 'viewer' } },
        },
        permissions: { read: { union: [{ computed: 'viewer' }, { tupleToUserset: { tupleset: 'parent', computed: 'admin' } }] } },
      },
    },
    permissions: { 'fs:read': { type: 'file', relation: 'read', list: false, source: { origin: 'test' } } },
    caveats: {},
    combine: { default: { algorithm: 'deny-overrides' } },
    principal: { ceiling: false, delegation: false, ancestry: 'parent', roles: {} },
    opaque: [],
  };
}

describe('authz-verify: a relation a RelationResolver answers', () => {
  it('is data the analysis ranges over: a wildcard row makes the permission public', async () => {
    const [never] = defineAssertions((kit) => [kit.never({ holder: 'public', permission: 'fs:read' })]).assertions;
    expect((await verifyAssertion(filesIR(), never)).result).to.equal('violated');
  });

  it('is a holder onlyVia names', async () => {
    // `public` names the wildcard row's holder (`public:file#viewer`), which `file#viewer` does not select (verdict.ts:47-52).
    const [admins, both] = defineAssertions(({ onlyVia }) => [onlyVia('fs:read', ['$global#admin']), onlyVia('fs:read', ['$global#admin', 'file#viewer', 'public'])]).assertions;
    expect((await verifyAssertion(filesIR(), admins)).result).to.equal('violated');
    expect((await verifyAssertion(filesIR(), both)).result).to.equal('holds');
  });
});

/** The shape `rbacToIR` compiles for a role `reader` with `{ permission: 'fs:read', relation: 'viewer' }`: role ∩ relation. */
function grantIR(): PolicyIR {
  const ir = filesIR();
  ir.types.$global.relations.reader = { allowed: ['user'], source: { kind: 'tuples', store: 'authz_assignment' } };
  ir.types.file.permissions.read = { union: [{ tupleToUserset: { tupleset: 'parent', computed: 'admin' } }, { intersection: [{ tupleToUserset: { tupleset: 'parent', computed: 'reader' } }, { computed: 'viewer' }] }] };
  return ir;
}

describe('authz-verify: a relation grant on a relation a RelationResolver answers (bounded engine)', function () {
  this.timeout(60_000);
  let z3: SatSolver | undefined;

  before(async function () {
    z3 = await z3Solver();
    if (z3 === undefined) {
      console.log('    z3-solver is not installed: the bounded case of a relation grant is skipped');
      this.skip();
    }
  });

  after(() => releaseSolver());

  it('refutes onlyVia, which the IR without the relation proved', async () => {
    const [admins] = defineAssertions(({ onlyVia }) => [onlyVia('fs:read', ['$global#admin'])]).assertions;
    const options = { k: 2, solver: () => Promise.resolve(z3) };
    expect((await verifyAssertion(grantIR(), admins, options)).result).to.equal('violated');
    // What authz-rbac compiled before this branch: the grant names a relation the IR does not define. Before Z-47 it was proved.
    const before = grantIR();
    delete before.types.file.relations.viewer;
    expect((await verifyAssertion(before, admins, options)).result).to.equal('unknown');
  });
});
