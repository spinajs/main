import 'mocha';
import { expect } from 'chai';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATABASES, TEMPLATES, usesDatabase } from '../src/options.js';
import { scaffold } from '../src/scaffold.js';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const REPO_LINK = /https:\/\/github\.com\/spinajs\/main\/(?:blob|tree)\/master\/([^)\s#?]+)/g;

const repoPaths = (text: string): string[] => [...text.matchAll(REPO_LINK)].map((match) => decodeURIComponent(match[1]));

describe('docs links of a generated app', () => {
  let tmp: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'create-spinajs-links-'));
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it('point at files of this repository', () => {
    const checked = new Set<string>();
    for (const template of TEMPLATES) {
      for (const db of DATABASES.filter((candidate) => usesDatabase(template) === (candidate !== 'none'))) {
        const { root, files } = scaffold({ directory: join(tmp, `${template}-${db}`), template, db, pm: 'npm', install: false, git: false }, '4.0.0');
        for (const file of files.filter((name) => name.endsWith('.md'))) {
          for (const path of repoPaths(readFileSync(join(root, file), 'utf8'))) {
            expect(existsSync(join(REPO_ROOT, path)), `${template} --db ${db}: ${file} links ${path}`).to.equal(true);
            checked.add(path);
          }
        }
      }
    }
    expect(checked).to.include('docs/getting-started.md');
  });

  it('point at files of this repository from the package README and manifest', () => {
    for (const file of ['README.md', 'package.json']) {
      for (const path of repoPaths(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'))) {
        expect(existsSync(join(REPO_ROOT, path)), `${file} links ${path}`).to.equal(true);
      }
    }
  });
});
