import 'mocha';
import { expect } from 'chai';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATABASES, TEMPLATES, usesDatabase } from '../src/options.js';
import { ownVersion } from '../src/package-json.js';
import type { AppPackageJson } from '../src/package-json.js';
import { scaffold } from '../src/scaffold.js';
import { readWorkspace, workspacePackage } from './e2e/support.js';

const PACKAGE_ROOT = fileURLToPath(new URL('../', import.meta.url));

interface ChangesetConfig {
  fixed: string[][];
  ignore: string[];
}

describe('pinned @spinajs versions', () => {
  let tmp: string;
  const workspace = readWorkspace(join(PACKAGE_ROOT, '..'));
  const changesets = JSON.parse(readFileSync(join(PACKAGE_ROOT, '..', '..', '.changeset', 'config.json'), 'utf8')) as ChangesetConfig;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'create-spinajs-pins-'));
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it('pins only public workspace packages that the release publishes at the creator version', () => {
    const pins = new Map<string, string>();
    for (const template of TEMPLATES) {
      for (const db of DATABASES.filter((candidate) => usesDatabase(template) === (candidate !== 'none'))) {
        const { root } = scaffold({ directory: join(tmp, `${template}-${db}`), template, db, pm: 'npm', install: false, git: false });
        const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as AppPackageJson;
        for (const [name, version] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
          if (name.startsWith('@spinajs/')) pins.set(name, version);
        }
      }
    }
    expect(pins.size).to.be.greaterThan(0);
    for (const [name, version] of pins) {
      expect(version, name).to.equal(ownVersion());
      const pkg = workspacePackage(name, workspace);
      expect(pkg.version, name).to.equal(ownVersion());
      const manifest = JSON.parse(readFileSync(join(pkg.dir, 'package.json'), 'utf8')) as { private?: boolean };
      expect(manifest.private, name).to.not.equal(true);
      expect(changesets.ignore, name).to.not.include(name);
    }
  });

  it('releases the creator and every @spinajs package in one fixed Changesets group', () => {
    expect(changesets.fixed.find((group) => group.includes('create-spinajs'))).to.include('@spinajs/*');
  });
});
