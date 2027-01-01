import { expect } from 'chai';
import type { SourceRef } from '@spinajs/manifest';
import { OBJECT_SECTIONS, SECTIONS, isArraySectionName, isSectionName, isSectionRef, refsOverlap, sectionOf } from '../src/index.js';

const source: SourceRef = { file: 'src/a.ts', line: 1, col: 1, package: 'pkg' };

describe('the section table', () => {
  it('lists every plugin section in the order a fragment writes them', () => {
    expect(Object.keys(SECTIONS)).to.deep.equal([
      'services', 'values', 'controllers', 'controllerBases', 'classProperties', 'socketControllers', 'socketControllerBases', 'socketContracts',
      'configModules', 'configUsages', 'models', 'migrations', 'schedules', 'commands', 'queueMessages', 'workflows', 'sqlQueries', 'sqlDialects', 'cacheModels', 'personalData', 'aiTools',
      'authz', 'tenancy',
    ]);
    expect(SECTIONS.personalData).to.equal('list');
    expect(SECTIONS.aiTools).to.equal('list');
    expect(Object.entries(SECTIONS).filter(([, kind]) => kind === 'object').map(([name]) => name)).to.deep.equal(['authz', 'tenancy']);
  });

  it('gives an object section every required key in fragment order, empty, and a new object each time', () => {
    expect(Object.keys(OBJECT_SECTIONS.authz.empty())).to.deep.equal(['resources', 'permissions', 'entryPoints', 'findings', 'ignores', 'flow']);
    expect(OBJECT_SECTIONS.authz.empty().flow).to.deep.equal({ entryPoints: 0, unresolvedRoots: 0, opaqueCalls: 0, externalCalls: 0, foreignModelQueries: 0 });
    expect(Object.keys(OBJECT_SECTIONS.tenancy.empty())).to.deep.equal(['models', 'entryPoints', 'escapes', 'ignores']);
    expect(OBJECT_SECTIONS.authz.empty()).to.not.equal(OBJECT_SECTIONS.authz.empty());
    expect(OBJECT_SECTIONS.tenancy.optional).to.deep.equal(['reaches']);
    expect(OBJECT_SECTIONS.authz.optional).to.deep.equal([]);
  });

  it('authz exists with a resource, an entry point or an ignore, and not with a permission or a finding alone', () => {
    const { empty, present } = OBJECT_SECTIONS.authz;
    expect(present(empty())).to.equal(false);
    expect(present({ ...empty(), resources: [{ type: 'invoice', model: 'pkg:Invoice', relations: [], source }] })).to.equal(true);
    expect(present({ ...empty(), entryPoints: [{ kind: 'cli', id: 'seed', access: [], source }] })).to.equal(true);
    expect(present({ ...empty(), ignores: [{ code: 'AUTHZ001', reason: 'seed data', source }] })).to.equal(true);
    expect(present({ ...empty(), permissions: [{ name: 'invoice:read', declaredIn: 'model' }] })).to.equal(false);
    expect(present({ ...empty(), findings: [{ code: 'AUTHZ001', severity: 'warning', message: 'x' }] })).to.equal(false);
  });

  it('tenancy exists with a model, a declared entry point, an escape or an ignore, and not with an undeclared entry point', () => {
    const { empty, present } = OBJECT_SECTIONS.tenancy;
    expect(present(empty())).to.equal(false);
    expect(present({ ...empty(), entryPoints: [{ kind: 'route', id: 'GET /a', tenancy: 'none', source }] })).to.equal(false);
    expect(present({ ...empty(), entryPoints: [{ kind: 'route', id: 'GET /a', tenancy: 'none', declared: 'NoTenant', source }] })).to.equal(true);
    expect(present({ ...empty(), escapes: [{ kind: 'runAcrossTenants', source }] })).to.equal(true);
    expect(present({ ...empty(), ignores: [{ code: 'TEN002', reason: 'report', source }] })).to.equal(true);
    expect(present({ ...empty(), models: [{ model: 'pkg:Invoice', tenant: { column: 'tenant_id' }, source }] })).to.equal(true);
  });

  it('reads section paths', () => {
    expect(isSectionName('models')).to.equal(true);
    expect(isSectionName('schemas')).to.equal(false);
    expect(isArraySectionName('models')).to.equal(true);
    expect(isArraySectionName('authz')).to.equal(false);
    expect(['models', 'authz', 'authz.flow', 'tenancy.models', 'tenancy.reaches'].every(isSectionRef)).to.equal(true);
    expect(['authz.ir', 'authz.policyHash', 'models.id', 'nothing', 'authz.', 'toString', 'authz.toString'].some(isSectionRef)).to.equal(false);
    expect(sectionOf('authz.entryPoints')).to.equal('authz');
    expect(sectionOf('models')).to.equal('models');
  });

  it('two paths overlap when they are the same, or one is the whole section of the other', () => {
    expect(refsOverlap('authz.entryPoints', 'authz.entryPoints')).to.equal(true);
    expect(refsOverlap('authz', 'authz.entryPoints')).to.equal(true);
    expect(refsOverlap('authz.entryPoints', 'authz')).to.equal(true);
    expect(refsOverlap('authz.entryPoints', 'authz.resources')).to.equal(false);
    expect(refsOverlap('models', 'models')).to.equal(true);
    expect(refsOverlap('models', 'migrations')).to.equal(false);
    expect(refsOverlap('authz.entryPoints', 'tenancy.entryPoints')).to.equal(false);
  });
});
