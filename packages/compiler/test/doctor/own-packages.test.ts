import 'mocha';
import { expect } from 'chai';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDoctorContext } from '../../src/doctor/index.js';
import { ownPackage } from '../../src/doctor/own-packages.js';
import { fixture } from './fixture.js';

const APP = { name: 'app', version: '0.0.0', root: '/fixture', outDir: 'lib' };

describe('doctor: own packages', () => {
  it('createDoctorContext reads package.json#spinajs.doctor.ownPackages of the app root, strings only', () => {
    const root = mkdtempSync(join(tmpdir(), 'doctor-own-'));
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'a', spinajs: { doctor: { ownPackages: ['@acme/*', 3, '', 'tools'] } } }));
    const manifest = fixture({ app: { name: 'a', version: '0.0.0', root, outDir: 'lib' } });
    expect(createDoctorContext(manifest, { cwd: root }).ownPackages).to.deep.equal(['@acme/*', 'tools']);
  });

  it('reads the list from the app root, not from the working directory', () => {
    const root = mkdtempSync(join(tmpdir(), 'doctor-own-root-'));
    const cwd = mkdtempSync(join(tmpdir(), 'doctor-own-cwd-'));
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'a', spinajs: { doctor: { ownPackages: ['@acme/*'] } } }));
    writeFileSync(join(cwd, 'package.json'), JSON.stringify({ name: 'monorepo', spinajs: { doctor: { ownPackages: ['@other/*'] } } }));
    const manifest = fixture({ app: { name: 'a', version: '0.0.0', root, outDir: 'lib' } });
    expect(createDoctorContext(manifest, { cwd }).ownPackages).to.deep.equal(['@acme/*']);
  });

  it('createDoctorContext leaves ownPackages out when the app lists none', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'doctor-own-none-'));
    expect(createDoctorContext(fixture(), { cwd })).to.not.have.property('ownPackages');
  });

  it('counts the app and the listed packages as own; * stops at a slash and the whole name must match', () => {
    const own = ownPackage(fixture({ app: APP }), { ownPackages: ['@acme/*', 'acme-*', 'tools'] });
    expect(['app', '@acme/billing', 'acme-reports', 'tools'].filter(own)).to.deep.equal(['app', '@acme/billing', 'acme-reports', 'tools']);
    expect(['@acme', '@acme/billing/extra', '@other/billing', 'tools-cli', 'xtools', 'acme', undefined].filter(own)).to.deep.equal([]);
  });

  it('counts only the app without a list', () => {
    const own = ownPackage(fixture({ app: APP }), {});
    expect(['app', '@acme/billing'].filter(own)).to.deep.equal(['app']);
  });
});
