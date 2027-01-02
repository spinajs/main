import * as chai from 'chai';
import 'mocha';
import { DefaultConditionCompiler, PermissionRegistryImpl } from '@spinajs/authz';
import { IREvaluator, MemoryTupleSource, boundTypes, mergeFragments, storedPolicyName, validateIR } from '@spinajs/authz-ir';
import type { CaveatContext, PolicyIR, PrincipalFacts, Truth } from '@spinajs/authz-ir';
import { fakeModelInitContext } from '@spinajs/authz-testing';
import { sha256 } from '@spinajs/util/crypto';

import { AbacModel, ConfigPolicyStore, MemoryPolicyStore, abacToIR, loadPolicy } from '../src/index.js';
import type { Policy } from '../src/index.js';

const expect = chai.expect;

function registry(): PermissionRegistryImpl {
  const r = new PermissionRegistryImpl();
  r.register([{ name: 'invoice:read', list: true }, { name: 'invoice:update' }], 'test');
  r.freeze();
  return r;
}

const parser = new DefaultConditionCompiler();
const load = (raws: readonly Record<string, unknown>[]) => raws.map((raw, i) => loadPolicy(raw, i, { source: 'config' }, (c, where) => parser.parse(c, where)));

const POLICIES = [
  { id: 'staff-read', effect: 'permit', permissions: ['invoice:*'], principalTypes: ['user'], when: { attr: 'principal.attributes.dept', eq: 'finance' } },
  { id: 'frozen-invoices', effect: 'deny', permissions: ['invoice:update'], when: { attr: 'resource.status', eq: 'frozen' }, reason: 'invoice_frozen' },
  { id: 'org-only', effect: 'permit', permissions: ['invoice:read'], scope: { type: 'org', id: 'o1' } },
];

function compile(): PolicyIR {
  const { ir, conflicts } = mergeFragments([abacToIR(load(POLICIES), registry())]);
  expect(conflicts).to.deep.equal([]);
  return ir;
}

async function truth(ir: PolicyIR, permission: string, principal: PrincipalFacts, context?: CaveatContext): Promise<Truth> {
  return (await new IREvaluator(ir, new MemoryTupleSource(ir)).check({ principal, permission, resource: { type: 'invoice', id: 'i1' }, ...(context ? { context } : {}) })).truth;
}

describe('authz-abac: abacToIR', () => {
  it('compiles permits and denies into caveated relations of the permission type', () => {
    const ir = compile();
    expect(validateIR(ir)).to.deep.equal([]);
    expect(ir.types.invoice.permissions.abac_deny_invoice_update).to.deep.equal({ caveat: 'abac_frozen_invoices', of: { intersection: [] } });
    expect(ir.caveats.abac_staff_read).to.deep.equal({
      params: { 'principal.attributes.dept': 'string' },
      expr: { attr: 'principal.attributes.dept', eq: 'finance' },
      principalTypes: ['user'],
    });
    expect(ir.permissions['invoice:update']).to.deep.equal({ type: 'invoice', relation: 'perm_invoice_update', list: false, source: { origin: 'config:authz.abac.policies' } });
    expect(ir.opaque).to.deep.equal([{ kind: 'rewrite', name: 'abac scope of policy org-only' }]);
  });

  it('evaluates the caveats: attributes decide, missing attributes and scopes are unknown', async () => {
    const ir = compile();
    const finance = { type: 'user', id: 'u1', attributes: { dept: 'finance' } };
    expect(await truth(ir, 'invoice:update', finance, { resource: { status: 'open' } })).to.equal('allow');
    expect(await truth(ir, 'invoice:update', finance, { resource: { status: 'frozen' } })).to.equal('deny');
    expect(await truth(ir, 'invoice:update', finance)).to.equal('unknown');
    expect(await truth(ir, 'invoice:update', { type: 'service', id: 's1', attributes: { dept: 'finance' } }, { resource: { status: 'open' } })).to.equal('deny');
    expect(await truth(ir, 'invoice:read', finance)).to.equal('allow');
    expect(await truth(ir, 'invoice:read', { type: 'user', id: 'u2', attributes: { dept: 'sales' } })).to.equal('unknown');
    const serviceWithUser = { type: 'service', id: 's1', attributes: { dept: 'finance' }, companions: [{ type: 'user', id: 'u9' }] };
    expect(await truth(ir, 'invoice:read', serviceWithUser)).to.equal('allow');
  });

  it('compiles a policy with targets and no when to principalTypes over an empty condition, and actorTypes to actor.type', () => {
    const { ir } = mergeFragments([abacToIR(load([{ id: 'bots', effect: 'permit', permissions: ['invoice:read'], principalTypes: ['service', 'agent'], actorTypes: ['agent'] }]), registry())]);
    expect(ir.caveats.abac_bots).to.deep.equal({ params: { 'actor.type': 'string' }, expr: { attr: 'actor.type', in: ['agent'] }, principalTypes: ['agent', 'service'] });
    const { ir: plain } = mergeFragments([abacToIR(load([{ id: 'services', effect: 'permit', permissions: ['invoice:read'], principalTypes: ['service'] }]), registry())]);
    expect(plain.caveats.abac_services).to.deep.equal({ params: {}, expr: { all: [] }, principalTypes: ['service'] });
    expect(validateIR(ir)).to.deep.equal([]);
  });

  it('policies whose ids give one caveat name each keep their own condition', async () => {
    const fragment = abacToIR(
      load([
        { id: 'x-1', effect: 'permit', permissions: ['invoice:read'], principalTypes: ['user'] },
        { id: 'x_1', effect: 'permit', permissions: ['invoice:*'], principalTypes: ['service'] },
        { id: 'x.1', effect: 'deny', permissions: ['invoice:update'], principalTypes: ['agent'] },
      ]),
      registry(),
    );
    const caveat = (type: string) => ({ params: {}, expr: { all: [] }, principalTypes: [type] });
    expect(fragment.caveats).to.deep.equal({ abac_x_1: caveat('user'), [`abacid_${sha256('x_1')}`]: caveat('service'), [`abacid_${sha256('x.1')}`]: caveat('agent') });
    expect(fragment.opaque).to.deep.equal([]);
    const { ir } = mergeFragments([fragment]);
    expect(validateIR(ir)).to.deep.equal([]);
    const user = { type: 'user', id: 'u1' };
    const service = { type: 'service', id: 's1' };
    expect([await truth(ir, 'invoice:read', user), await truth(ir, 'invoice:update', user), await truth(ir, 'invoice:update', service)]).to.deep.equal(['allow', 'deny', 'allow']);
  });

  it('stored stores: every registered permission gets a stored placeholder in its permit and deny relations', () => {
    const fragment = abacToIR(load(POLICIES), registry(), { storedStores: ['db'] });
    const name = storedPolicyName('abac', 'db');
    for (const def of registry().all()) {
      const type = def.types[0];
      const binding = fragment.permissions![def.name];
      for (const rel of [binding.permit!, binding.deny!]) expect(JSON.stringify(fragment.types![type].permissions[rel])).to.contain(JSON.stringify({ opaque: name }));
    }
    expect(fragment.opaque).to.deep.include({ kind: 'rewrite', name });
  });

  it('without stored stores the fragment is unchanged', () => {
    expect(abacToIR(load(POLICIES), registry(), { storedStores: [] })).to.deep.equal(abacToIR(load(POLICIES), registry()));
  });

  it("toIR with stored: 'opaque' leaves out the stored policies and names their store", async () => {
    const P1: Policy = { id: 'p1', effect: 'permit', permissions: ['invoice:read'], when: { attr: 'principal.attributes.dept', eq: 'finance' }, source: 'config' };
    const P2: Policy = { id: 'p2', effect: 'deny', permissions: ['invoice:update'], when: { attr: 'resource.status', eq: 'frozen' }, source: 'memory' };
    const m = new AbacModel({ stores: [new ConfigPolicyStore([P1]), new MemoryPolicyStore([P2])] });
    await m.init(fakeModelInitContext({ permissions: registry() }));
    const opaque = JSON.stringify(m.toIR({ config: () => undefined as never, stored: 'opaque' }));
    const include = JSON.stringify(m.toIR({ config: () => undefined as never }));
    expect(opaque).to.not.contain(`abac_${P2.id}`);
    expect(opaque).to.contain(`abac_${P1.id}`);
    expect(opaque).to.contain(storedPolicyName('abac', 'memory'));
    expect(include).to.contain(`abac_${P2.id}`);
    expect(include).to.not.contain(storedPolicyName('abac', 'memory'));
  });
});

describe('authz-abac: a permission of several resource types', () => {
  function files(): PermissionRegistryImpl {
    const r = new PermissionRegistryImpl();
    r.register([{ name: 'fs:read', types: ['fs', 'dir', 'file'] }], 'test');
    r.freeze();
    return r;
  }
  const FILES = [
    { id: 'files-open', effect: 'permit', permissions: ['fs:read'], resourceTypes: ['file'] },
    { id: 'no-dirs', effect: 'deny', permissions: ['fs:read'], resourceTypes: ['dir'] },
  ];

  it('binds each type its policies apply to, each with its own terms', async () => {
    const { ir, conflicts } = mergeFragments([abacToIR(load(FILES), files())]);
    expect(conflicts).to.deep.equal([]);
    expect(validateIR(ir)).to.deep.equal([]);
    expect(boundTypes(ir.permissions['fs:read'])).to.deep.equal(['dir', 'file']);
    const truthOn = async (type: string): Promise<Truth> => (await new IREvaluator(ir, new MemoryTupleSource(ir)).check({ principal: { type: 'user', id: 'u1' }, permission: 'fs:read', resource: { type, id: 'x:a' } })).truth;
    expect([await truthOn('file'), await truthOn('dir')]).to.deep.equal(['allow', 'deny']);
  });

  it('one policy on several types holds one caveat', () => {
    const fragment = abacToIR(load([{ id: 'staff-files', effect: 'permit', permissions: ['fs:read'], principalTypes: ['user'], when: { attr: 'principal.attributes.dept', eq: 'it' } }]), files());
    expect(Object.keys(fragment.types!)).to.deep.equal(['fs', 'dir', 'file']);
    expect(Object.keys(fragment.caveats!)).to.deep.equal(['abac_staff_files']);
  });

  it('compiles a permission of one type to the same IR as before', () => {
    expect(compile().permissions['invoice:read']).to.not.have.property('also');
  });
});
