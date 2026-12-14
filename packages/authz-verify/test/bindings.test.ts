import 'mocha';
import { expect } from 'chai';

import type { PolicyIR, RelationDef } from '@spinajs/authz-ir';
import { accessOf, bindingViews, defineAssertions, permissionDiff, permissionMatrix, verifyAssertion } from '../src/index.js';

const root = (): RelationDef => ({ allowed: ['$global'], source: { kind: 'ancestor', via: '$global' } });

/** fs:read on the fs root through a role, and on files also through the file ACL; fs:stat on the root only. */
function filesIR(statOnFiles: boolean): PolicyIR {
  return {
    version: 1,
    types: {
      $global: { relations: { admin: { allowed: ['user'], source: { kind: 'tuples', store: 'authz_assignment' } } }, permissions: {} },
      fs: { relations: { parent: root() }, permissions: { read: { tupleToUserset: { tupleset: 'parent', computed: 'admin' } } } },
      file: {
        relations: { parent: root(), viewer: { allowed: ['user', 'user:*'], source: { kind: 'resolver', type: 'file', relation: 'viewer' } } },
        permissions: { read: { union: [{ computed: 'viewer' }, { tupleToUserset: { tupleset: 'parent', computed: 'admin' } }] } },
      },
    },
    permissions: {
      'fs:read': { type: 'fs', relation: 'read', also: { file: 'read' }, list: false, source: { origin: 'test' } },
      'fs:stat': { type: 'fs', relation: 'read', ...(statOnFiles ? { also: { file: 'read' } } : {}), list: false, source: { origin: 'test' } },
    },
    caveats: {},
    combine: { default: { algorithm: 'deny-overrides' } },
    principal: { ceiling: false, delegation: false, ancestry: 'parent', roles: {} },
    opaque: [],
  };
}

/** The violation sits on the alphabetically last view: `zip` sorts after `fs`, and its relation has another name. */
function zipIR(): PolicyIR {
  const ir = filesIR(false);
  ir.types.zip = { relations: ir.types.file.relations, permissions: { open: ir.types.file.permissions.read } };
  delete ir.types.file;
  ir.permissions['fs:read'] = { ...ir.permissions['fs:read'], also: { zip: 'open' } };
  return ir;
}

describe('authz-verify: a permission bound to several types', () => {
  it('splits the IR into one view per bound type, each permission bound where it applies', () => {
    const views = bindingViews(filesIR(false));
    expect(views.map((v) => Object.entries(v.permissions).map(([p, b]) => `${p}@${b.type}#${b.relation}`))).to.deep.equal([['fs:read@file#read'], ['fs:read@fs#read', 'fs:stat@fs#read']]);
  });

  it('finds a violation on a type other than the first', async () => {
    const [never, only] = defineAssertions(({ never: n, onlyVia }) => [n({ holder: 'public', permission: 'fs:read' }), onlyVia('fs:read', ['$global#admin'])]).assertions;
    expect((await verifyAssertion(filesIR(true), never)).result).to.equal('violated');
    expect((await verifyAssertion(filesIR(true), only)).result).to.equal('violated');
  });

  it('checks implies on each type: a permission missing on one type does not follow', async () => {
    const [implies] = defineAssertions((kit) => [kit.implies('fs:read', 'fs:stat')]).assertions;
    expect((await verifyAssertion(filesIR(true), implies)).result).to.equal('holds');
    expect((await verifyAssertion(filesIR(false), implies)).result).to.equal('violated');
  });

  it('reports in the matrix what a holder reaches on any type', () => {
    const m = permissionMatrix(filesIR(false));
    expect([accessOf(m, 'file#viewer', 'fs:read'), accessOf(m, 'file#viewer', 'fs:stat'), accessOf(m, 'public:file#viewer', 'fs:read')]).to.deep.equal(['always', 'never', 'always']);
  });

  it('diffs a widened cell on a type other than the first from its exact path', async () => {
    const base = filesIR(false);
    base.types.file.permissions.read = { tupleToUserset: { tupleset: 'parent', computed: 'admin' } };
    const row = (await permissionDiff(base, filesIR(false))).rows.find((r) => r.holder === 'file#viewer' && r.permission === 'fs:read');
    expect([row?.before, row?.after, row?.engine, row?.counterexample?.resource.type]).to.deep.equal(['never', 'always', 'exact', 'file']);
  });

  it('analyses every view: a violation on the last one', async () => {
    const [never, only] = defineAssertions(({ never: n, onlyVia }) => [n({ holder: 'public', permission: 'fs:read' }), onlyVia('fs:read', ['$global#admin'])]).assertions;
    expect((await verifyAssertion(zipIR(), never)).result).to.equal('violated');
    expect((await verifyAssertion(zipIR(), only)).result).to.equal('violated');
    expect(accessOf(permissionMatrix(zipIR()), 'zip#viewer', 'fs:read')).to.equal('always');
  });

  it('diffs a widened cell on a second type from its own direct path', async () => {
    const base = filesIR(false);
    base.types.file.permissions.read = { tupleToUserset: { tupleset: 'parent', computed: 'admin' } };
    const head = filesIR(false);
    head.types.file.permissions.read = { union: [{ computed: 'viewer' }, { intersection: [] }] };
    const row = (await permissionDiff(base, head)).rows.find((r) => r.holder === 'file#viewer' && r.permission === 'fs:read');
    expect([row?.code, row?.counterexample?.tuples.map((t) => `${t.object.type}#${t.relation}`)]).to.deep.equal(['AZV010', ['file#viewer']]);
  });
});
