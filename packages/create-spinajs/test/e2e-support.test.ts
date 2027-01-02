import 'mocha';
import { expect } from 'chai';
import { ALL_CASES, linkTarballs, selectedCases, spinajsClosure, tarballName } from './e2e/support.js';
import type { WorkspacePackage } from './e2e/support.js';
import type { AppPackageJson } from '../src/package-json.js';

const ws = (name: string, dependencies: Record<string, string> = {}, peerDependencies: Record<string, string> = {}, optionalPeers: string[] = []): [string, WorkspacePackage] => [
  name,
  { name, version: '1.0.0', dir: `/repo/packages/${name.replace('@spinajs/', '')}`, dependencies, peerDependencies, optionalPeers: new Set(optionalPeers) },
];

const workspace = new Map([
  ws('@spinajs/a', { '@spinajs/b': '1.0.0', lodash: '^4.0.0' }),
  ws('@spinajs/b', {}, { '@spinajs/c': '1.0.0', '@spinajs/d': '1.0.0' }, ['@spinajs/d']),
  ws('@spinajs/c'),
  ws('@spinajs/d'),
  ws('@spinajs/e'),
]);

describe('e2e support', () => {
  it('follows dependencies and required peers, not optional peers', () => {
    expect(spinajsClosure(['@spinajs/a', 'mocha'], workspace)).to.deep.equal(['@spinajs/a', '@spinajs/b', '@spinajs/c']);
  });

  it('names tarballs as npm pack does', () => {
    expect(tarballName('@spinajs/http', '4.0.0')).to.equal('spinajs-http-4.0.0.tgz');
    expect(tarballName('create-spinajs', '4.0.0')).to.equal('create-spinajs-4.0.0.tgz');
  });

  it('points a direct dependency and its override at the same tarball', () => {
    const pkg: AppPackageJson = {
      name: 'x',
      version: '0.1.0',
      private: true,
      type: 'module',
      engines: { node: '>=24.11.0' },
      scripts: {},
      dependencies: { '@spinajs/a': '1.0.0', lodash: '^4.0.0' },
      devDependencies: { mocha: '^10.2.0' },
    };
    const linked = linkTarballs(pkg, ['@spinajs/a', '@spinajs/b'], '/tmp/t', workspace);
    expect(linked.dependencies).to.deep.equal({ '@spinajs/a': 'file:/tmp/t/spinajs-a-1.0.0.tgz', lodash: '^4.0.0' });
    expect(linked.devDependencies).to.deep.equal({ mocha: '^10.2.0' });
    expect(linked.overrides).to.deep.equal({ '@spinajs/a': 'file:/tmp/t/spinajs-a-1.0.0.tgz', '@spinajs/b': 'file:/tmp/t/spinajs-b-1.0.0.tgz' });
  });

  it('runs every case by default and the named ones on request', () => {
    expect(selectedCases(undefined)).to.deep.equal(ALL_CASES);
    expect(selectedCases('api:none')).to.deep.equal([{ template: 'api', db: 'none' }]);
    expect(() => selectedCases('web:none')).to.throw('Unknown template "web"');
  });
});
