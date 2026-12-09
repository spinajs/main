import * as chai from 'chai';
import 'mocha';

import { RbacAssignmentTerm, parsePrincipalSubjectKey, parseRbacPlanArgs, rbacPlanArgs } from '../../src/index.js';
import type { RbacAssignmentPlanArgs } from '../../src/index.js';

const expect = chai.expect;

const args = (over: Partial<RbacAssignmentPlanArgs> = {}): RbacAssignmentPlanArgs => rbacPlanArgs({ subjects: ['user:alice'], roles: [{ role: 'editor' }], global: false, ...over });

describe('rbac.assignment args', () => {
  it('canonical: sorted, deduplicated, frozen', () => {
    const a = rbacPlanArgs({ subjects: ['user:b', 'user:a', 'user:b'], roles: [{ role: 'z' }, { role: 'a', scopeTypes: ['project', 'org'] }, { role: 'z' }], global: false });
    expect(a).to.deep.equal({ subjects: ['user:a', 'user:b'], roles: [{ role: 'a', scopeTypes: ['org', 'project'] }, { role: 'z' }], global: false });
    expect(Object.isFrozen(a.roles)).to.equal(true);
  });

  it('parse refuses unknown keys and wrong types', () => {
    expect(() => parseRbacPlanArgs({ ...args(), extra: 1 })).to.throw('rbac.assignment: unknown args key(s) extra');
    expect(() => parseRbacPlanArgs({ ...args(), roles: [{ role: 'x', when: 1 }] })).to.throw('rbac.assignment: roles[0] has unknown key(s) when');
    expect(() => parseRbacPlanArgs({ ...args(), global: 'yes' })).to.throw('rbac.assignment: global must be a boolean');
    expect(() => parseRbacPlanArgs({ ...args(), membership: false, memberKeys: [] })).to.throw('rbac.assignment: unknown args key(s) membership, memberKeys');
    expect(parseRbacPlanArgs(JSON.parse(JSON.stringify(args())))).to.deep.equal(args());
  });

  it('tagHolders: canonical groups, refused when malformed, kept by atoms', () => {
    const a = args({ roles: [{ role: 'billing', tag: 'paid' }], tagHolders: [{ roles: ['pm'], scopeTypes: ['project', 'org'] }, { roles: ['viewer', 'billing'] }, { roles: ['billing', 'viewer'] }] });
    expect(a.tagHolders).to.deep.equal([{ roles: ['billing', 'viewer'] }, { roles: ['pm'], scopeTypes: ['org', 'project'] }]);
    expect(parseRbacPlanArgs(JSON.parse(JSON.stringify(a)))).to.deep.equal(a);
    expect(() => parseRbacPlanArgs({ ...a, tagHolders: 'all' })).to.throw('rbac.assignment: tagHolders must be an array');
    expect(() => parseRbacPlanArgs({ ...a, tagHolders: [{ roles: ['x'], deny: true }] })).to.throw('rbac.assignment: tagHolders[0] has unknown key(s) deny');
    expect(() => parseRbacPlanArgs({ ...a, tagHolders: [{ roles: 'x' }] })).to.throw('rbac.assignment: tagHolders[0].roles must be an array of non-empty strings');
    expect(new RbacAssignmentTerm().atoms(a)).to.deep.equal([a]);
    expect(args().tagHolders).to.equal(undefined);
  });

  it('refuses a deny term with a tag or tagHolders: no deny role carries requiresTag', () => {
    const deny = args({ roles: [{ role: 'blocked' }], global: true, deny: true });
    expect(parseRbacPlanArgs(JSON.parse(JSON.stringify(deny)))).to.deep.equal(deny);
    expect(() => parseRbacPlanArgs({ ...deny, roles: [{ role: 'blocked', tag: 'paid' }] })).to.throw('rbac.assignment: a deny term carries no tag or tagHolders');
    expect(() => parseRbacPlanArgs({ ...deny, tagHolders: [{ roles: ['viewer'] }] })).to.throw('rbac.assignment: a deny term carries no tag or tagHolders');
  });

  it('a principal subject key names one principal; wildcards and sets name none', () => {
    expect(parsePrincipalSubjectKey('user:%2A')).to.deep.equal({ type: 'user', id: '*' });
    expect(parsePrincipalSubjectKey('user:*')).to.equal(undefined);
    expect(parsePrincipalSubjectKey('team:t1#member')).to.equal(undefined);
  });

  it('atoms: one term per role entry, each canonical, so a row matching the same atoms holds the same roles', () => {
    const a = args({ subjects: ['user:alice', 'team:t1#member'], roles: [{ role: 'viewer' }, { role: 'editor', scopeTypes: ['org'] }], global: true });
    expect(new RbacAssignmentTerm().atoms(JSON.parse(JSON.stringify(a)))).to.deep.equal([
      { subjects: a.subjects, roles: [{ role: 'editor', scopeTypes: ['org'] }], global: true },
      { subjects: a.subjects, roles: [{ role: 'viewer' }], global: true },
    ]);
    expect(new RbacAssignmentTerm().atoms(args())).to.deep.equal([args()]);
  });
});
