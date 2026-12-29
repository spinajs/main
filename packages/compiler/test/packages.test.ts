import { expect } from 'chai';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fragmentOf } from '../src/dependency-bases.js';
import { owningPackage } from '../src/schema/framework-members.js';

describe('the package of a file and its fragment', () => {
  const root = mkdtempSync(join(tmpdir(), 'cx-21b-'));
  const write = (path: string, content: string): void => {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  };
  write('pkg/package.json', JSON.stringify({ name: 'named', version: '1.2.3', spinajs: { manifest: 'lib/manifest.fragment.json' } }));
  write('pkg/src/nested/package.json', JSON.stringify({ type: 'module' }));
  write('pkg/src/broken/package.json', '{');
  const owner = { name: 'named', version: '1.2.3', root: join(root, 'pkg'), fragment: 'lib/manifest.fragment.json' };

  after(() => rmSync(root, { recursive: true, force: true }));

  it('walks past a package.json without a name, and past one that is not JSON', () => {
    expect(owningPackage(join(root, 'pkg/src/nested/file.ts'))).to.deep.equal(owner);
    expect(owningPackage(join(root, 'pkg/src/broken/file.ts'))?.name).to.equal('named');
  });

  it('reads a dependency fragment only when it validates', () => {
    expect(fragmentOf(owner)).to.deep.equal({ owner, problem: 'ships no manifest fragment' });
    write('pkg/lib/manifest.fragment.json', JSON.stringify({ manifestVersion: 1 }));
    expect(fragmentOf(owner)).to.deep.equal({ owner, problem: 'has a manifest fragment this compiler cannot read' });
  });
});
