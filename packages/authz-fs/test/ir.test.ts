import * as chai from 'chai';
import 'mocha';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { GLOBAL, PermissionRegistryImpl } from '@spinajs/authz';
import type { ResourceRef } from '@spinajs/authz';
import { GLOBAL_OBJECT, IREvaluator, IRFragmentSource, MemoryTupleSource, mergeFragments, validateIR } from '@spinajs/authz-ir';
import type { ObjectRef, PolicyIR, Truth } from '@spinajs/authz-ir';
import { MemoryAssignmentStore, MemoryRoleStore, RbacModel, compileGrants, compileRoles, rbacToIR, roleRelation } from '@spinajs/authz-rbac';
import type { Assignment, RoleDef } from '@spinajs/authz-rbac';
import { fakeEvaluationContext, fakeModelInitContext, userPrincipal, voteTruth } from '@spinajs/authz-testing';
import { bindingViews, bounded, defineAssertions, releaseSolver, verifyAssertion } from '@spinajs/authz-verify';
import type { BoundedQuery } from '@spinajs/authz-verify';
import { DI } from '@spinajs/di';

import { FS_ANCESTRY, FS_PERMISSIONS, FsIRFragmentSource, FsResourceAdapter, fsAncestors, fsToIR } from '../src/index.js';

const expect = chai.expect;

function registry(): PermissionRegistryImpl {
  const r = new PermissionRegistryImpl();
  r.register(FS_PERMISSIONS, 'adapter:fs');
  r.freeze();
  return r;
}

const role = (name: string, permission: string, extra: Partial<Omit<RoleDef, 'name' | 'grants'>> = {}): RoleDef => ({ name, extends: [], assignable: true, source: 'test', ...extra, grants: [{ permission }] });

/** reader reads at $global, a filesystem or a directory; blocked denies reading at a filesystem or a directory and below. */
const ROLES: readonly RoleDef[] = [role('reader', 'fs:read', { scopeTypes: ['$global', 'fs', 'dir'] }), role('blocked', 'fs:read', { deny: true, scopeTypes: ['fs', 'dir'] })];

/** What RbacModel.toIR and, with `chain`, this package compile into the domain policy; without it, the IR before v4-z-45. */
function compile(roles: readonly RoleDef[], chain: boolean): PolicyIR {
  const reg = registry();
  const graph = compileRoles(roles);
  const { ir, conflicts } = mergeFragments([rbacToIR(graph, compileGrants(graph, reg), reg), ...(chain ? [fsToIR()] : [])]);
  expect(conflicts).to.deep.equal([]);
  expect(validateIR(ir)).to.deep.equal([]);
  return ir;
}

const user = (id: string) => ({ type: 'user', id });
const FILE: ResourceRef = { type: 'file', id: 'uploads:reports/2026/q3.pdf' };

const objectOf = (r: ResourceRef): ObjectRef => {
  if (r.type === GLOBAL_OBJECT.type) return GLOBAL_OBJECT;
  if (typeof r.id !== 'string') throw new Error(`${r.type} names no object`);
  return { type: r.type, id: r.id };
};

/** The parent tuples of the file's chain, as the replay derives them; a filesystem's parent is read as $global. */
function chainOf(source: MemoryTupleSource, ref: ResourceRef): MemoryTupleSource {
  const chain = fsAncestors(ref) ?? [];
  for (let i = 0; i + 2 < chain.length; i++) source.add(objectOf(chain[i]), 'parent', objectOf(chain[i + 1]));
  return source;
}

// ann reads through a directory two levels above the file, bo is blocked at its filesystem; cy reads off the path,
// dee is blocked on another filesystem.
const HELD: ReadonlyArray<readonly [string, string, ResourceRef]> = [
  ['ann', 'reader', { type: 'dir', id: 'uploads:reports' }],
  ['bo', 'reader', GLOBAL],
  ['bo', 'blocked', { type: 'fs', id: 'uploads' }],
  ['cy', 'reader', { type: 'dir', id: 'uploads:other' }],
  ['dee', 'reader', GLOBAL],
  ['dee', 'blocked', { type: 'fs', id: 'archive' }],
];
const WHO = ['ann', 'bo', 'cy', 'dee'];

async function engineTruths(): Promise<Record<string, Truth>> {
  const assignments = HELD.map(([who, name, scope], i): Assignment => ({ id: `a${i}`, subject: { type: 'user', id: who }, role: name, scope, source: 'test' }));
  const model = new RbacModel({ roles: new MemoryRoleStore(ROLES), assignments: new MemoryAssignmentStore(assignments), log: { warn: () => undefined } });
  await model.init(fakeModelInitContext({ model: 'rbac', permissions: registry() }));
  model.grantIndex();
  const out: Record<string, Truth> = {};
  for (const who of WHO) out[who] = voteTruth(await model.evaluate({ principal: userPrincipal(who), permission: 'fs:read', resource: FILE }, fakeEvaluationContext({ adapters: [new FsResourceAdapter()] })));
  return out;
}

async function irTruths(chain: boolean): Promise<Record<string, Truth>> {
  const ir = compile(ROLES, chain);
  const source = chainOf(new MemoryTupleSource(ir), FILE);
  for (const [who, name, scope] of HELD) source.add(objectOf(scope), roleRelation(name), user(who));
  const out: Record<string, Truth> = {};
  for (const who of WHO) out[who] = (await new IREvaluator(ir, source).check({ principal: user(who), permission: 'fs:read', resource: objectOf(FILE) })).truth;
  return out;
}

describe('authz-fs: the scope chain of fs refs in the policy IR', function () {
  this.timeout(60_000);

  it('gives a file and a directory a directory or the filesystem root as parent, and a filesystem $global', () => {
    const types = fsToIR().types ?? {};
    const pathParent = { allowed: ['dir', 'fs'], source: { kind: 'ancestor', via: FS_ANCESTRY } };
    expect([types.file.relations.parent, types.dir.relations.parent, types.fs.relations.parent]).to.deep.equal([pathParent, pathParent, { allowed: ['$global'], source: { kind: 'ancestor', via: '$global' } }]);
  });

  it('is registered at import, so every policy compiled in this process holds it', () => {
    expect(DI.resolve(Array.ofType(IRFragmentSource)).map((s) => s.constructor)).to.include(FsIRFragmentSource);
  });

  it('is registered in a fresh process by importing the package, as the CLI and a worker do', () => {
    const code = [
      "import { DI } from '@spinajs/di';",
      "import { IRFragmentSource } from '@spinajs/authz-ir';",
      "await import('@spinajs/authz-fs');",
      "process.stdout.write('\\nMODELS ' + JSON.stringify(DI.resolve(Array.ofType(IRFragmentSource)).map((s) => s.fragment().model)));",
    ].join('\n');
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8', timeout: 60_000 });
    expect(run.status, run.stderr).to.equal(0);
    const line = run.stdout.split('\n').find((l) => l.startsWith('MODELS ')) ?? '';
    const models: unknown = JSON.parse(line.slice('MODELS '.length));
    expect(models).to.deep.equal(['adapter:fs']);
  });

  it('reads a role held at a directory or a filesystem for the file under it, permit and deny, as the engine does', async () => {
    const engine = await engineTruths();
    expect(engine).to.deep.equal({ ann: 'allow', bo: 'deny', cy: 'deny', dee: 'allow' });
    expect(await irTruths(true)).to.deep.equal(engine);
    // Before this branch a file's only parent was $global: ann's permit and bo's deny were not read.
    expect(await irTruths(false)).to.deep.equal({ ...engine, ann: 'deny', bo: 'allow' });
  });
});

/** writer writes at a directory, sharer shares at a filesystem: one principal holding both may write and share what is under both. */
const SPLIT: readonly RoleDef[] = [role('writer', 'fs:write', { scopeTypes: ['dir'] }), role('sharer', 'fs:share', { scopeTypes: ['fs'] })];

const verifiable = (chain: boolean): PolicyIR => compile(SPLIT, chain);

/** The single-binding engines read the first type of a permission bound to several, so they get the file view (FSACL-F5). */
function onFiles(ir: PolicyIR): PolicyIR {
  const view = bindingViews(ir).find((v) => Object.entries(v.permissions).some(([p, b]) => p === 'fs:write' && b.type === 'file'));
  if (view === undefined) throw new Error('no view binds fs:write on files');
  return view;
}

describe('authz-fs: authz:verify over the scope chain of fs refs', function () {
  this.timeout(180_000);
  const [separated] = defineAssertions((kit) => [kit.separated('fs:write', 'fs:share')]).assertions;
  const both: BoundedQuery = { checks: [{ permission: 'fs:write', allowed: true }, { permission: 'fs:share', allowed: true }] };

  before(async function () {
    if ((await bounded(onFiles(verifiable(false)), both, { k: 1 })).code === 'AZV090') {
      console.log('    z3-solver is not installed: the verifier tests of the fs scope chain are skipped');
      this.skip();
    }
  });

  after(() => releaseSolver());

  it('finds, with the real solver, the principal who writes at a directory and shares at its filesystem', async () => {
    const v = await bounded(onFiles(verifiable(true)), both, { k: 2 });
    expect([v.result, v.engine]).to.deep.equal(['violated', 'bounded']);
    expect(v.counterexample?.tuples.some((t) => t.relation === 'parent' && t.subject.type === 'dir')).to.equal(true);
    expect((await bounded(onFiles(verifiable(false)), both, { k: 2 })).result).to.equal('holds');
  });

  it('reports separated(fs:write, fs:share) violated, where it reported holds before the chain', async () => {
    expect((await verifyAssertion(verifiable(true), separated, { k: 2 })).result).to.equal('violated');
    expect((await verifyAssertion(verifiable(false), separated, { k: 2 })).result).to.equal('holds');
  });
});
