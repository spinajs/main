import 'mocha';
import { expect } from 'chai';
import type { AuthorizationModel } from '@spinajs/authz';

import { GLOBAL_OBJECT, IREvaluator, MemoryTupleSource, compileModels, mergeFragments, policyHash, validateIR } from '../../src/index.js';
import type { IRFragment, RelationDef, Rewrite } from '../../src/index.js';

const tuples = { kind: 'tuples', store: 't' } as const;
const source = { origin: 'test' };

const rebac: IRFragment = {
  model: 'rebac',
  types: {
    org: { relations: { member: { allowed: ['user'], source: tuples } }, permissions: {} },
    doc: { relations: { parent: { allowed: ['org'], source: { kind: 'column', model: 'Doc', column: 'org_id' } }, viewer: { allowed: ['user'], source: tuples } }, permissions: { view: { union: [{ computed: 'viewer' }, { tupleToUserset: { tupleset: 'parent', computed: 'member' } }] } } },
  },
  permissions: { 'doc:read': { type: 'doc', permit: 'view', list: true, source } },
};

const rbac: IRFragment = {
  model: 'rbac',
  types: {
    $global: { relations: { admin: { allowed: ['user'], source: tuples } }, permissions: { can_doc_read: { computed: 'admin' } } },
    org: { relations: {}, permissions: { can_doc_read: { tupleToUserset: { tupleset: 'parent', computed: 'can_doc_read' } } } },
    doc: { relations: { blocked: { allowed: ['user'], source: tuples } }, permissions: { can_doc_read: { tupleToUserset: { tupleset: 'parent', computed: 'can_doc_read' } } } },
  },
  permissions: { 'doc:read': { type: 'doc', permit: 'can_doc_read', deny: 'blocked', source }, 'doc:delete': { type: 'doc', permit: 'can_doc_read', source } },
  roles: { admin: [{ type: '$global', relation: 'admin' }] },
};

describe('mergeFragments', () => {
  it('adds $global, closes root types at it and binds a lone permitting model directly', () => {
    const { ir, conflicts } = mergeFragments([rebac]);
    expect(conflicts).to.deep.equal([]);
    expect(Object.keys(ir.types)).to.deep.equal(['$global', 'org', 'doc']);
    expect(ir.types.org.relations.parent).to.deep.equal({ allowed: ['$global'], source: { kind: 'ancestor', via: '$global' } });
    expect(ir.types.doc.relations.parent.source.kind).to.equal('column');
    expect(ir.types.$global.relations).to.deep.equal({});
    expect(ir.permissions['doc:read']).to.deep.equal({ type: 'doc', relation: 'view', list: true, source });
    expect(validateIR(ir)).to.deep.equal([]);
  });

  it('combines several models deny-overrides, unions roles and lists models without a fragment as opaque', () => {
    const { ir, conflicts } = mergeFragments([rbac, rebac], { models: ['rebac', 'rbac', 'custom'] });
    expect(conflicts).to.deep.equal([]);
    expect(ir.permissions['doc:read']).to.deep.equal({ type: 'doc', relation: 'perm_doc_read', list: true, source });
    expect(ir.types.doc.permissions.perm_doc_read).to.deep.equal({ exclusion: { base: { union: [{ computed: 'view' }, { computed: 'can_doc_read' }] }, subtract: { computed: 'blocked' } } });
    expect(ir.permissions['doc:delete'].relation).to.equal('can_doc_read');
    expect(ir.principal.roles).to.deep.equal({ admin: [{ type: '$global', relation: 'admin' }] });
    expect(ir.opaque).to.deep.equal([{ kind: 'model', name: 'custom' }]);
    expect(validateIR(ir)).to.deep.equal([]);
  });

  it('binds a deny-only permission to a relation that never permits', () => {
    const deny: IRFragment = { model: 'abac', types: { doc: { relations: { frozen: { allowed: ['user:*'], source: tuples } }, permissions: {} } }, permissions: { 'doc:update': { type: 'doc', deny: 'frozen', source } } };
    const { ir } = mergeFragments([rebac, deny]);
    expect(ir.types.doc.permissions.perm_doc_update).to.deep.equal({ priority: [] });
  });

  it('keeps the first of two different definitions and reports the conflict; binds a permission on each type it names', () => {
    const other: IRFragment = { model: 'other', types: { doc: { relations: { viewer: { allowed: ['group#member'], source: tuples } }, permissions: {} } }, permissions: { 'doc:read': { type: 'org', permit: 'member', source } } };
    const { ir, conflicts } = mergeFragments([rebac, other]);
    expect(ir.types.doc.relations.viewer.allowed).to.deep.equal(['user']);
    expect(conflicts.map((c) => c.path)).to.deep.equal(['types.doc.relations.viewer']);
    expect(ir.permissions['doc:read'].also).to.deep.equal({ org: 'member' });
  });

  it('puts the defaults of a fragment on every type but $global that does not define the name', () => {
    const defaults: IRFragment = { model: 'd', defaults: { relations: {}, permissions: { can_x: { tupleToUserset: { tupleset: 'parent', computed: 'can_x' } }, member: { computed: 'viewer' } } } };
    const { ir } = mergeFragments([rebac, { model: 'g', types: { $global: { relations: {}, permissions: { can_x: { priority: [] } } } } }, defaults]);
    expect(ir.types.$global.permissions.can_x).to.deep.equal({ priority: [] });
    expect(ir.types.org.permissions.can_x).to.deep.equal({ tupleToUserset: { tupleset: 'parent', computed: 'can_x' } });
    expect(ir.types.org.permissions.member).to.equal(undefined);
    expect(ir.types.doc.permissions.member).to.deep.equal({ computed: 'viewer' });
  });

  it('puts a default relation and a default permission of one name on a type together, and holds the role there', () => {
    const stored: RelationDef = { allowed: ['user'], source: { kind: 'tuples', store: 'authz_assignment' } };
    const reach: Rewrite = { union: [{ this: true }, { tupleToUserset: { tupleset: 'parent', computed: 'helper' } }] };
    const chain: IRFragment = {
      model: 'orm',
      types: {
        org: { relations: {}, permissions: {} },
        doc: { relations: { parent: { allowed: ['org'], source: { kind: 'ancestor', via: 'adapter' } } }, permissions: {} },
        team: { relations: {}, permissions: { helper: { priority: [] } } },
      },
    };
    const held: IRFragment = {
      model: 'rbac',
      types: { $global: { relations: { helper: stored }, permissions: {} } },
      defaults: { relations: { helper: stored }, permissions: { helper: reach } },
      roles: { helper: [{ type: '$global', relation: 'helper' }] },
    };
    const { ir, conflicts } = mergeFragments([chain, held]);
    expect(conflicts.map((c) => c.path)).to.deep.equal(['types.team.relations.helper']);
    for (const type of ['org', 'doc']) {
      expect(ir.types[type].relations.helper, type).to.deep.equal({ allowed: ['user'], source: { kind: 'tuples', store: 'authz_assignment' } });
      expect(ir.types[type].permissions.helper, type).to.deep.equal(reach);
    }
    expect(ir.types.team.relations.helper).to.equal(undefined);
    expect(ir.types.team.permissions.helper).to.deep.equal({ priority: [] });
    expect(ir.types.$global.permissions.helper).to.equal(undefined);
    expect(ir.principal.roles.helper).to.deep.equal([
      { type: '$global', relation: 'helper' },
      { type: 'doc', relation: 'helper' },
      { type: 'org', relation: 'helper' },
    ]);
  });

  it('reports a default relation that meets a name another model defines on the type, and keeps a permission default silent', () => {
    const stored: RelationDef = { allowed: ['user'], source: { kind: 'tuples', store: 'authz_assignment' } };
    const column: RelationDef = { allowed: ['user'], source: { kind: 'column', model: 'Invoice', column: 'author_id' } };
    const orm: IRFragment = { model: 'orm', types: { org: { relations: {}, permissions: {} }, invoice: { relations: { owner: column }, permissions: {} } } };
    const rbac: IRFragment = {
      model: 'rbac',
      types: { $global: { relations: { owner: stored }, permissions: {} }, org: { relations: {}, permissions: { can_x: { computed: 'owner' } } } },
      defaults: { relations: { owner: stored }, permissions: { owner: { union: [{ this: true }, { tupleToUserset: { tupleset: 'parent', computed: 'owner' } }] }, can_x: { tupleToUserset: { tupleset: 'parent', computed: 'can_x' } } } },
      roles: { owner: [{ type: '$global', relation: 'owner' }] },
    };
    const { ir, conflicts } = mergeFragments([orm, rbac]);
    expect(conflicts.map((c) => [c.path, c.message])).to.deep.equal([['types.invoice.relations.owner', 'types.invoice.relations.owner is defined differently by two models; the first definition is kept']]);
    expect(ir.types.invoice.relations.owner).to.deep.equal(column);
    expect(ir.types.org.relations.owner).to.deep.equal(stored);
    expect(ir.types.org.permissions.can_x).to.deep.equal({ computed: 'owner' });
    expect(ir.principal.roles.owner).to.deep.equal([
      { type: '$global', relation: 'owner' },
      { type: 'org', relation: 'owner' },
    ]);
    // The same default relation handed over twice is one definition, not a conflict.
    expect(mergeFragments([{ model: 'orm', types: { org: { relations: {}, permissions: {} } } }, rbac, { ...rbac, model: 'rbac2' }]).conflicts).to.deep.equal([]);
  });

  it('evaluates a $global grant down the closed chain', async () => {
    const { ir } = mergeFragments([rbac, rebac]);
    const data = new MemoryTupleSource(ir).add(GLOBAL_OBJECT, 'admin', { type: 'user', id: 'a' }).setColumn('Doc', 'org_id', { type: 'doc', id: 'd1' }, { type: 'org', id: 'o1' });
    const ev = new IREvaluator(ir, data);
    expect((await ev.check({ principal: { type: 'user', id: 'a' }, permission: 'doc:read', resource: { type: 'doc', id: 'd1' } })).truth).to.equal('allow');
    expect((await ev.check({ principal: { type: 'user', id: 'b' }, permission: 'doc:read', resource: { type: 'doc', id: 'd1' } })).truth).to.equal('deny');
  });
});

describe('compileModels', () => {
  it('collects the toIR fragments of the models and passes each its context', async () => {
    const seen: string[] = [];
    const models = [
      { name: 'rebac', toIR: (ctx: { config: (p: string) => unknown }) => (seen.push(String(ctx.config('x'))), rebac) },
      { name: 'legacy' },
    ] as unknown as AuthorizationModel[];
    const { ir } = await compileModels(models, (m) => ({ config: <T>(path: string) => `${m.name}.${path}` as T }));
    expect(seen).to.deep.equal(['rebac.x']);
    expect(ir.permissions['doc:read'].relation).to.equal('view');
    expect(ir.opaque).to.deep.equal([{ kind: 'model', name: 'legacy' }]);
  });
});

describe('principal narrowing: companions', () => {
  it("records companions: 'refuse', and leaves the principal section and the hash as they were otherwise", () => {
    const plain = mergeFragments([rebac]).ir;
    const allowed = mergeFragments([rebac], { principal: { companions: 'allow' } }).ir;
    const refused = mergeFragments([rebac], { principal: { companions: 'refuse' } }).ir;
    expect(plain.principal).to.deep.equal({ ceiling: true, delegation: true, ancestry: 'parent', roles: {} });
    expect(policyHash(allowed)).to.equal(policyHash(plain));
    expect(refused.principal).to.deep.equal({ ceiling: true, delegation: true, ancestry: 'parent', roles: {}, companions: 'refuse' });
    expect(policyHash(refused)).to.not.equal(policyHash(plain));
    expect(validateIR(refused)).to.deep.equal([]);
  });
});

describe('mergeFragments: fallbacks', () => {
  const resolver = (type: string, relation: string): RelationDef => ({ allowed: ['user'], source: { kind: 'resolver', type, relation } });
  const grants: IRFragment = {
    model: 'rbac',
    types: { file: { relations: {}, permissions: { read: { union: [{ computed: 'viewer' }, { computed: 'owner' }] } } } },
    permissions: { 'fs:read': { type: 'file', permit: 'read', source } },
    fallbacks: { file: { viewer: resolver('file', 'viewer'), owner: resolver('file', 'owner') } },
  };
  const columns: IRFragment = { model: 'orm', types: { file: { relations: { owner: { allowed: ['user'], source: { kind: 'column', model: 'File', column: 'owner_id' } } }, permissions: {} } } };

  it('adds a fallback where no fragment defines the name, and keeps the definition of a fragment that does', () => {
    const { ir, conflicts } = mergeFragments([grants, columns]);
    expect(conflicts).to.deep.equal([]);
    expect(ir.types.file.relations.viewer).to.deep.equal(resolver('file', 'viewer'));
    expect(ir.types.file.relations.owner.source.kind).to.equal('column');
    expect(validateIR(ir)).to.deep.equal([]);
  });

  it('creates the type a fallback names and closes it at $global', () => {
    const { ir } = mergeFragments([{ model: 'rbac', fallbacks: { dir: { viewer: resolver('dir', 'viewer') } } }]);
    expect(ir.types.dir.relations).to.deep.equal({ viewer: resolver('dir', 'viewer'), parent: { allowed: ['$global'], source: { kind: 'ancestor', via: '$global' } } });
  });

  it('reports two fallbacks of one name that differ and keeps the first', () => {
    const other: IRFragment = { model: 'abac', fallbacks: { file: { viewer: { allowed: ['user', 'user:*'], source: { kind: 'resolver', type: 'file', relation: 'viewer' } } } } };
    const { ir, conflicts } = mergeFragments([grants, other]);
    expect(conflicts.map((c) => c.path)).to.deep.equal(['types.file.relations.viewer']);
    expect(ir.types.file.relations.viewer).to.deep.equal(resolver('file', 'viewer'));
  });

  it('adds no fallback over a permission of that name', () => {
    const rebac: IRFragment = { model: 'rebac', types: { file: { relations: {}, permissions: { viewer: { intersection: [] } } } } };
    const { ir } = mergeFragments([rebac, grants]);
    expect(Object.keys(ir.types.file.relations)).to.not.include('viewer');
    expect(ir.types.file.relations.owner).to.deep.equal(resolver('file', 'owner'));
  });

  it('leaves out a fallback named parent and reports it, so the type keeps its ancestry', () => {
    const { ir, conflicts } = mergeFragments([{ model: 'rbac', fallbacks: { dir: { parent: resolver('dir', 'parent'), viewer: resolver('dir', 'viewer') } } }]);
    expect(conflicts.map((c) => c.path)).to.deep.equal(['types.dir.relations.parent']);
    expect(ir.types.dir.relations.parent).to.deep.equal({ allowed: ['$global'], source: { kind: 'ancestor', via: '$global' } });
    expect(ir.types.dir.relations.viewer).to.deep.equal(resolver('dir', 'viewer'));
  });
});
