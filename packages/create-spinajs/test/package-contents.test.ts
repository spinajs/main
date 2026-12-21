import 'mocha';
import { expect } from 'chai';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DATABASES, TEMPLATES, usesDatabase } from '../src/options.js';
import { layersOf } from '../src/templates.js';

const PACKAGE_ROOT = fileURLToPath(new URL('../', import.meta.url));

interface PackResult {
  files: Array<{ path: string }>;
}

// npm is a .cmd shim on Windows, so the command goes through a shell.
function packedFiles(): string[] {
  const pack = spawnSync('npm pack --dry-run --json --ignore-scripts', { cwd: PACKAGE_ROOT, shell: true, encoding: 'utf8' });
  if (pack.status !== 0) throw new Error(`npm pack --dry-run failed with ${String(pack.status)}:\n${pack.stderr}`);
  const [result] = JSON.parse(pack.stdout) as PackResult[];
  return result.files.map((file) => file.path);
}

describe('the npm package', () => {
  it('ships every layer of every template and database pair', function () {
    this.timeout(60_000);
    const files = packedFiles();
    for (const template of TEMPLATES) {
      for (const db of DATABASES.filter((candidate) => usesDatabase(template) === (candidate !== 'none'))) {
        for (const layer of layersOf(template, db)) {
          expect(files.some((file) => file.startsWith(`templates/${layer}/`)), `${template} --db ${db}: templates/${layer}`).to.equal(true);
        }
      }
    }
  });
});
