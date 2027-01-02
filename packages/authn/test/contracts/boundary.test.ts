import * as chai from 'chai';
import 'mocha';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const expect = chai.expect;

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC_DIR = join(PKG_ROOT, 'src', 'contracts');
// @spinajs/exceptions has no dependencies and di and util load it anyway; contracts throw its CodedHttpException.
// RecoveryCodeStore makes and hashes its codes, which needs node:crypto and @spinajs/util/crypto.
const ALLOWED_PACKAGES = ['@spinajs/di', '@spinajs/exceptions', '@spinajs/principal', '@spinajs/util', '@spinajs/util/crypto', 'node:crypto'];

// Reads DI internals (protected/private maps) so a registration made at load
// time cannot hide behind the public API.
const PROBE = `
  const { DI } = await import('@spinajs/di');
  const root = DI.RootContainer;
  const registry = root.Registry.registry;
  const cache = root.Cache.cache;
  if (!(registry instanceof Map) || !(cache instanceof Map)) throw new Error('DI internals changed: registry or cache is not a Map');
  const name = (x) => (typeof x === 'function' ? x.name : x && x.constructor ? x.constructor.name : typeof x);
  const snapshot = () => ({
    registry: [...registry].map(([k, v]) => [k, v.map(name)]),
    cache: [...cache].map(([k, v]) => [k, v.map(name)]),
    events: root.eventNames().map(String),
  });
  const before = snapshot();
  await import('@spinajs/authn/contracts');
  await import('@spinajs/authn/store-throttle');
  console.log(JSON.stringify({ before, after: snapshot() }));`;

function listFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts'))
    .map((file) => join(dir, file));
}

function specifiersOf(file: string): string[] {
  const info = ts.preProcessFile(readFileSync(file, 'utf8'), true, true);
  return [...info.importedFiles, ...info.referencedFiles, ...info.typeReferenceDirectives].map((f) => f.fileName);
}

function isInside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

describe('@spinajs/authn/contracts boundary', () => {
  it('imports nothing outside src/contracts except @spinajs/di, @spinajs/exceptions, @spinajs/principal and @spinajs/util', () => {
    const imports = listFiles(SRC_DIR).flatMap((file) => specifiersOf(file).map((spec) => ({ file, spec })));
    const allowed = (file: string, spec: string): boolean => (spec.startsWith('.') ? isInside(SRC_DIR, resolve(dirname(file), spec)) : ALLOWED_PACKAGES.includes(spec));

    expect(imports.map((i) => i.spec), 'scanner found no import in src/contracts').to.include('./principal.js');
    expect(imports.filter((i) => !allowed(i.file, i.spec)).map((i) => `${relative(PKG_ROOT, i.file)}: ${i.spec}`)).to.deep.eq([]);
  });

  it('loading the contracts and the store throttle registers nothing in the root container', function () {
    this.timeout(60000);
    const { NODE_OPTIONS: _loader, ...env } = process.env;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', PROBE], { cwd: PKG_ROOT, encoding: 'utf8', env });
    expect(run.status, run.stderr).to.eq(0);
    const { before, after } = JSON.parse(run.stdout.trim().split(/\r?\n/).at(-1) ?? '') as { before: unknown; after: unknown };
    expect(after).to.deep.eq(before);
  });
});
