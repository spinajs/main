import 'mocha';
import { expect } from 'chai';
import { Ajv2020 } from 'ajv/dist/2020.js';

import { GLOBAL_OBJECT, IREvaluator, MemoryTupleSource, POLICY_IR_SCHEMA, boundTypes, irToRebacConfig, mergeFragments, relationOn, validateIR } from '../../src/index.js';
import type { IRFragment, ObjectRef, PolicyIR } from '../../src/index.js';
import { docsIR } from '../fixtures/docs.js';

const user = (id: string) => ({ type: 'user', id });
const folder = (id: string): ObjectRef => ({ type: 'folder', id });
const source = { origin: 'test' };

/** doc:read is also bound on folders, to the folder's own `view`. */
function both(): PolicyIR {
  const ir = docsIR();
  ir.permissions['doc:read'] = { ...ir.permissions['doc:read'], also: { folder: 'view' } };
  return ir;
}

describe('a permission bound to several types (PermissionBinding.also)', () => {
  it('names the relation of each type', () => {
    const b = both().permissions['doc:read'];
    expect([boundTypes(b), relationOn(b, 'doc'), relationOn(b, 'folder'), relationOn(b, 'group')]).to.deep.equal([['doc', 'folder'], 'view', 'view', undefined]);
  });

  it('is checked and listed on every type it is bound to, and denied elsewhere', async () => {
    const ir = both();
    const ev = new IREvaluator(ir, new MemoryTupleSource(ir).add(folder('f1'), 'parent', GLOBAL_OBJECT).add(folder('f1'), 'viewer', user('u1')));
    expect((await ev.check({ principal: user('u1'), permission: 'doc:read', resource: folder('f1') })).truth).to.equal('allow');
    const other = await ev.check({ principal: user('u1'), permission: 'doc:read', resource: { type: 'group', id: 'g1' } });
    expect([other.truth, other.tree.label]).to.deep.equal(['deny', 'doc:read applies to doc, folder, not group']);
    const listed: string[] = [];
    for await (const o of ev.listObjects({ principal: user('u1'), permission: 'doc:read', type: 'folder' })) listed.push(o.id);
    expect(listed).to.deep.equal(['f1']);
  });

  it('is checked by validateIR and the schema on every bound type', () => {
    expect(validateIR(both())).to.deep.equal([]);
    const broken = both();
    broken.permissions['doc:read'] = { ...broken.permissions['doc:read'], also: { folder: 'missing' } };
    expect(validateIR(broken).map((d) => [d.code, d.message])).to.deep.equal([['IR005', 'doc:read is bound to folder#missing, which does not exist']]);
    const validate = new Ajv2020({ allErrors: true, strict: true }).compile(POLICY_IR_SCHEMA);
    expect(validate(both()), JSON.stringify(validate.errors)).to.equal(true);
    const empty = both();
    empty.permissions['doc:read'] = { ...empty.permissions['doc:read'], also: {} };
    expect(validate(empty)).to.equal(false);
  });

  it('merges each type of a fragment binding with the votes of that type', () => {
    const a: IRFragment = {
      model: 'a',
      types: { doc: { relations: {}, permissions: { a_read: { intersection: [] } } }, folder: { relations: {}, permissions: { a_read: { intersection: [] } } } },
      permissions: { 'doc:read': { type: 'doc', also: ['folder'], permit: 'a_read', source } },
    };
    const b: IRFragment = {
      model: 'b',
      types: { folder: { relations: { banned: { allowed: ['user'], source: { kind: 'tuples', store: 't' } } }, permissions: {} } },
      permissions: { 'doc:read': { type: 'folder', deny: 'banned', source } },
    };
    const { ir, conflicts } = mergeFragments([a, b]);
    expect(conflicts).to.deep.equal([]);
    expect(ir.permissions['doc:read']).to.deep.equal({ type: 'doc', relation: 'a_read', also: { folder: 'perm_doc_read' }, list: false, source });
    expect(ir.types.folder.permissions.perm_doc_read).to.deep.equal({ exclusion: { base: { computed: 'a_read' }, subtract: { computed: 'banned' } } });
  });

  it('adds no also for a permission of one type', () => {
    const { ir } = mergeFragments([{ model: 'a', types: { doc: { relations: {}, permissions: { a_read: { intersection: [] } } } }, permissions: { 'doc:read': { type: 'doc', permit: 'a_read', source } } }]);
    expect(Object.keys(ir.permissions['doc:read'])).to.not.include('also');
  });

  it('keeps the first type in a ReBAC config and says so', () => {
    const out = irToRebacConfig(both());
    expect(out.permissions['doc:read']).to.equal('doc#view');
    expect(out.problems).to.include('doc:read: bound to doc, folder; a ReBAC permission names one type, so only doc is kept');
  });

  it('checks a second type through its own relation', async () => {
    const ir = docsIR();
    ir.permissions['doc:read'] = { ...ir.permissions['doc:read'], also: { folder: 'owner' } };
    const f1 = folder('f1');
    const ev = new IREvaluator(ir, new MemoryTupleSource(ir).add(f1, 'viewer', user('u1')).add(f1, 'owner', user('u2')));
    const truth = async (id: string) => (await ev.check({ principal: user(id), permission: 'doc:read', resource: f1 })).truth;
    expect([await truth('u1'), await truth('u2')]).to.deep.equal(['deny', 'allow']);
  });

  it('combines each type through its own route', () => {
    const tuples = { kind: 'tuples', store: 't' } as const;
    const rel = (n: string) => ({ doc: { relations: { [n]: { allowed: ['user'], source: tuples } }, permissions: {} }, folder: { relations: { [n]: { allowed: ['user'], source: tuples } }, permissions: {} } });
    const a: IRFragment = { model: 'a', types: rel('ok'), permissions: { 'doc:read': { type: 'doc', also: ['folder'], permit: 'ok', source } } };
    const b: IRFragment = { model: 'b', types: rel('no'), permissions: { 'doc:read': { type: 'doc', also: ['folder'], deny: 'no', source } } };
    const { ir } = mergeFragments([a, b], { combine: { default: { algorithm: 'deny-overrides' }, types: { folder: { algorithm: 'permit-overrides' } } } });
    // permit-overrides on folder: the permit alone grants there; deny-overrides on doc subtracts the deny.
    expect([ir.permissions['doc:read'].also, ir.types.doc.permissions.perm_doc_read]).to.deep.equal([{ folder: 'ok' }, { exclusion: { base: { computed: 'ok' }, subtract: { computed: 'no' } } }]);
  });

  it('reports an also that names the binding\'s own type', () => {
    const ir = both();
    ir.permissions['doc:read'] = { ...ir.permissions['doc:read'], also: { doc: 'view', folder: 'view' } };
    expect(validateIR(ir).map((d) => [d.code, d.message])).to.deep.equal([['IR005', 'doc:read: also names doc, the type it is bound to']]);
  });
});
