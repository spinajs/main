import * as chai from 'chai';
import 'mocha';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DefaultConditionCompiler, PermissionRegistryImpl } from '@spinajs/authz';
import { abacToIR, loadPolicy } from '@spinajs/authz-abac';
import { canonicalize, mergeFragments, validateIR } from '@spinajs/authz-ir';
import type { IRFragment } from '@spinajs/authz-ir';
import { compileGrants, compileRoles, rbacToIR } from '@spinajs/authz-rbac';
import type { RoleDef } from '@spinajs/authz-rbac';

const expect = chai.expect;

const GOLDEN = resolve(process.cwd(), '../authz-ir/test/fixtures/impact-3-3.ir.json');

/** The config of impact summary §3.3: the RBAC roles, the one ABAC policy, and the scope chain the ORM and the adapter compile. */
const ROLES: RoleDef[] = [
  { name: 'invoice.viewer', extends: [], assignable: false, source: 'test', grants: [{ permission: 'invoice:read' }] },
  { name: 'accountant', extends: ['invoice.viewer'], assignable: true, scopeTypes: ['org'], source: 'test', grants: [{ permission: 'invoice:approve' }] },
  { name: 'clerk', extends: [], assignable: true, source: 'test', grants: [{ permission: 'invoice:read', relation: 'owner' }] },
];
const FROZEN = { id: 'frozen-invoices', effect: 'deny', permissions: ['invoice:update'], when: { attr: 'resource.status', eq: 'frozen' }, reason: 'invoice_frozen' };
const SCOPES: IRFragment = {
  model: 'orm',
  types: {
    org: { relations: {}, permissions: {} },
    project: { relations: { parent: { allowed: ['org'], source: { kind: 'ancestor', via: 'adapter' } } }, permissions: {} },
    invoice: { relations: { parent: { allowed: ['project'], source: { kind: 'column', model: 'Invoice', column: 'project_id' } }, owner: { allowed: ['user'], source: { kind: 'column', model: 'Invoice', column: 'author_id' }, companionsHold: true } }, permissions: {} },
  },
};

function registry(): PermissionRegistryImpl {
  const r = new PermissionRegistryImpl();
  r.register([{ name: 'invoice:read', list: true }, { name: 'invoice:approve' }, { name: 'invoice:update' }], 'test');
  r.freeze();
  return r;
}

describe('the §3.3 golden IR', () => {
  it('is what rbacToIR, abacToIR and the scope chain emit for the §3.3 config (UPDATE_GOLDEN=1 rewrites it)', () => {
    const reg = registry();
    const graph = compileRoles(ROLES);
    const parser = new DefaultConditionCompiler();
    const policy = loadPolicy(FROZEN, 0, { source: 'config' }, (c, where) => parser.parse(c, where));
    const { ir, conflicts } = mergeFragments([rbacToIR(graph, compileGrants(graph, reg), reg), abacToIR([policy], reg), SCOPES]);
    expect(conflicts).to.deep.equal([]);
    expect(validateIR(ir)).to.deep.equal([]);
    const actual = `${canonicalize(ir)}\n`;
    if (process.env.UPDATE_GOLDEN === '1') writeFileSync(GOLDEN, actual);
    expect(actual).to.equal(readFileSync(GOLDEN, 'utf8'));
  });
});
