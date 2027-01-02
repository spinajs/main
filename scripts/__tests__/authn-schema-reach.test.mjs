import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DI } from '@spinajs/di';
import { CONFIGURATION_SCHEMA } from '@spinajs/configuration-common';

const PACKAGES = resolve(dirname(fileURLToPath(import.meta.url)), '../../packages');

const COMMENTS = /\/\*[\s\S]*?\*\/|(^|[^:])\/\/[^\n]*/g;
const READ = /(?:@Config|@AutoinjectService|\bservice|\.get)(?:<[^>]*>)?\(\s*(?:['"](authn(?:\.\w+)+)|\[\s*['"](authn)['"])/g;
// A lookup through a constant: a literal that is a whole authn.* path, in a module that calls any `.get(`.
const PATH_LITERAL = /(['"`])(authn(?:\.\w+)+)\1/g;
const GET_CALL = /\.get(?:<[^>]*>)?\(/;
const VALUE_IMPORT = /^\s*(?:import|export)\s+(?!type\s)(?:[^'";]*?\sfrom\s+)?['"](\.[^'"]+)['"]/gm;
const REGISTERS_AT_IMPORT = /^\s*registerConfigurationSchemaAtImport\(/m;
// Only a side-effect import is sure to load a registration: TypeScript drops an import whose names are types.
const sideEffectImport = (pkg) => new RegExp(`^\\s*import\\s+['"]@spinajs/${pkg}/register-schema['"]`, 'm');

function pathsRead(text) {
  const code = text.replace(COMMENTS, '$1');
  const paths = [...code.matchAll(READ)].map((m) => m[1] ?? m[2]);
  return GET_CALL.test(code) ? [...paths, ...[...code.matchAll(PATH_LITERAL)].map((m) => m[2])] : paths;
}

/** The texts of `file` and of the modules of its package it loads through relative imports. */
function reachedTexts(file) {
  const texts = new Map();
  const queue = [file];
  for (const current of queue) {
    if (texts.has(current)) continue;
    const text = readFileSync(current, 'utf8');
    texts.set(current, text);
    for (const [, specifier] of text.matchAll(VALUE_IMPORT)) {
      const base = resolve(dirname(current), specifier);
      const found = [base.replace(/\.js$/, '.ts'), `${base}.ts`, join(base, 'index.ts')].find((candidate) => existsSync(candidate));
      if (found) queue.push(found);
    }
  }
  return [...texts.values()];
}

/** The authn.* schemas by package: what the module that registers them adds to DI. */
async function schemasByPackage() {
  const seen = new Set();
  const owners = [];
  // authn first: the others import its registration.
  for (const file of ['authn/src/register-schema.ts', ...globSync('authn-*/src/**/*schema.ts', { cwd: PACKAGES })]) {
    if (!REGISTERS_AT_IMPORT.test(readFileSync(join(PACKAGES, file), 'utf8'))) continue;
    const [pkg, , ...rest] = file.replaceAll('\\', '/').split('/');
    await import(pathToFileURL(join(PACKAGES, pkg, 'lib', ...rest).replace(/\.ts$/, '.js')).href);
    for (const schema of await DI.resolve(Array.ofType(CONFIGURATION_SCHEMA))) {
      if (seen.has(schema)) continue;
      seen.add(schema);
      if (/^authn(\.|$)/.test(schema.$configurationModule)) owners.push({ pkg, module: schema.$configurationModule, schema });
    }
  }
  return owners.sort((a, b) => b.module.length - a.module.length);
}

/** The package whose schema declares `path`; of two the one with the narrower module, and that one also when none does. */
function ownerOf(owners, path) {
  const near = owners.filter(({ module }) => path === module || path.startsWith(`${module}.`));
  const declares = ({ module, schema }) => {
    const keys = path.slice(module.length).split('.').filter(Boolean);
    return keys.reduce((node, key) => node?.properties?.[key], schema) !== undefined;
  };
  return (near.find(declares) ?? near[0]).pkg;
}

// Checked per module, not per package index: a module that reads authn.* can load without the index, by a directory
// scan or a CLI command, after the Configuration resolved. Its defaults and limits would then be undefined.
test('a module that reads authn.* loads the registration of the schema that owns the key', async () => {
  const owners = await schemasByPackage();
  const readers = globSync('*/src/**/*.ts', { cwd: PACKAGES })
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => !file.startsWith('authn/') && !file.endsWith('.d.ts'))
    .map((file) => ({ file, paths: pathsRead(readFileSync(join(PACKAGES, file), 'utf8')) }))
    .filter(({ paths }) => paths.length > 0);
  assert.ok(readers.length > 30, `the scan finds the known readers, not ${readers.length}`);

  const missing = readers.flatMap(({ file, paths }) => {
    const [pkg] = file.split('/');
    const { dependencies = {}, peerDependencies = {} } = JSON.parse(readFileSync(join(PACKAGES, pkg, 'package.json'), 'utf8'));
    const texts = reachedTexts(join(PACKAGES, file));
    return [...new Set(paths.map((path) => ownerOf(owners, path)))]
      .filter((owner) => {
        if (owner === pkg) return !texts.some((text) => REGISTERS_AT_IMPORT.test(text));
        // A package that it does not depend on is not asked for.
        if (owner !== 'authn' && !(`@spinajs/${owner}` in { ...dependencies, ...peerDependencies })) return false;
        return !texts.some((text) => sideEffectImport(owner).test(text));
      })
      .map((owner) => `${file}: ${owner}`);
  });
  assert.deepEqual(missing, []);
});
