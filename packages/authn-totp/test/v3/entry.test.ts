import 'mocha';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const LIB = resolve(PKG, 'lib');
const SPECIFIER = /(?:^|[;\s])(?:import|export)\s*(?:[^'";]*?\sfrom\s*)?['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/gm;

/** The packages the built module graph from `entry` imports, followed through its relative imports. */
function packagesImportedFrom(entry: string): Set<string> {
  const packages = new Set<string>();
  const seen = new Set<string>();
  const queue = [resolve(LIB, entry)];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const m of readFileSync(file, 'utf8').matchAll(SPECIFIER)) {
      const spec = m[1] ?? m[2];
      if (spec.startsWith('.')) {
        const target = resolve(dirname(file), spec);
        assert.ok(existsSync(target), `${file} imports ${spec}, which is not built`);
        queue.push(target);
      } else {
        packages.add(spec);
      }
    }
  }
  return packages;
}

/** What a fresh process has registered in DI after importing the root entry, and then authn-orm when asked. */
async function registrationsAfterImport(withOrm: boolean): Promise<Record<string, string[]>> {
  const script = `
    import { DI } from '@spinajs/di';
    import { AuthnThrottle, MfaSecretStore } from '@spinajs/authn/contracts';
    await import('@spinajs/authn-totp');
    if (process.argv[1] === 'orm') await import('@spinajs/authn-orm');
    const names = (t) => (DI.getRegisteredTypes(t) ?? []).map((x) => x.name);
    process.stdout.write(JSON.stringify({ migrations: names('__migrations__'), throttles: names(AuthnThrottle), stores: names(MfaSecretStore) }) + '\\n', () => process.exit(0));
  `;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, withOrm ? 'orm' : 'root'], { cwd: PKG, maxBuffer: 16 * 1024 * 1024 });
  const line = stdout
    .trim()
    .split('\n')
    .filter((l) => l.startsWith('{"migrations"'))
    .pop();
  assert.ok(line, `no result line in: ${stdout}`);
  return JSON.parse(line);
}

describe('v3 entry points: authn-orm is opt-in', function () {
  this.timeout(120000);

  it('the root entry imports only side-effect-free subpaths of authn-orm', () => {
    const root = packagesImportedFrom('index.js');
    assert.ok(!root.has('@spinajs/authn-orm'), 'the root entry reaches the main entry of authn-orm');
    assert.ok(root.has('@spinajs/authn-orm/identity'));
  });

  it('importing the root entry registers no authn-orm migration, DB default or MFA store', async () => {
    const r = await registrationsAfterImport(false);
    assert.ok(!r.migrations.includes('AuthnInitial_2026_10_02_00_00_00'), r.migrations.join());
    assert.ok(!r.throttles.includes('DbAuthnThrottle'), r.throttles.join());
    assert.deepStrictEqual(r.stores, []);
  });

  it('importing @spinajs/authn-orm registers DbMfaStore as the MfaSecretStore', async () => {
    const r = await registrationsAfterImport(true);
    assert.deepStrictEqual(r.stores, ['DbMfaStore']);
    assert.ok(r.migrations.includes('AuthnInitial_2026_10_02_00_00_00'), r.migrations.join());
    assert.ok(r.throttles.includes('DbAuthnThrottle'), r.throttles.join());
  });
});
