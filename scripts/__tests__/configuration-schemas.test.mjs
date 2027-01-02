import { test } from 'node:test';
import assert from 'node:assert/strict';
import { globSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const glob = (pattern) => globSync(pattern, { cwd: root }).map((p) => p.replaceAll('\\', '/'));
const read = (path) => readFileSync(join(root, path), 'utf8');
// The real path: with a lower-case drive letter every module loads twice, and DI has two root containers.
const load = (path) => import(pathToFileURL(realpathSync.native(join(root, path))).href);

/** What broke each check before it existed. Take a repaired one off, never add one. */
const KNOWN_SECRETS = [
  'authn.audit.hashKey.secret',
  'authn.local.pepper.previous.*.secret',
  'authn.local.pepper.secret',
  'authn.oidc.providers.*.clientSecret.secret',
  'authn.webhooks.*.secret.secret',
];
const KNOWN_UNDECLARED = ['fs.s3.config', 'users.http.tokens.hiddenPermissions'];
const KNOWN_UNSEEN = [
  'spinajs/queue.configuration.schema.json',
  'spinajs/queue.outbox.configuration.schema.json',
  'spinajs/queue.routing.configuration.schema.json',
  'spinajs/templates.image.configuration.schema.json',
  'spinajs/templates.pdf.configuration.schema.json',
];

const fragments = glob('packages/*/lib/manifest.fragment.json').map((p) => JSON.parse(read(p)));
assert.ok(fragments.length > 0, 'no manifest fragment: run `npm run build` first');

const built = glob('packages/*/lib/**/*.js').map((path) => ({ path, text: read(path) }));
// From the running modules, not the fragments: a fragment leaves out what a function or an expression computes.
for (const { path } of built.filter(({ text }) => /registerConfigurationSchemaAtImport\(|asValue\(CONFIGURATION_SCHEMA/.test(text))) await load(path);
const { DI } = await load('packages/di/lib/index.js');
const schemas = DI.get(Array.ofType('__configurationSchema__')).map((schema) => ({ schema, path: schema.$configurationModule.split('.') }));

const check = (found, known, message) => {
  assert.deepEqual([...found].filter(([key]) => !known.includes(key)), [], message);
  assert.deepEqual(known.filter((key) => !found.has(key)), [], 'repaired: take them off the list');
};

const SECRET = /^(?!require).*(password|passphrase|secret|token|credential|dsn|(api|private|access|encryption)key)s?$/i;
const REFERENCE = 'aws-secrets://app/some-name';
const refuses = ({ pattern, not }) => (pattern !== undefined && !new RegExp(pattern).test(REFERENCE)) || (not?.pattern !== undefined && new RegExp(not.pattern).test(REFERENCE));

/** Every string of a schema with its path; list items and named entries are `*`. */
function* strings(schema, path) {
  if (!schema || typeof schema !== 'object') return;
  if ([schema.type].flat().includes('string')) yield { schema, path };
  for (const [key, child] of Object.entries(schema.properties ?? {})) yield* strings(child, [...path, key]);
  for (const child of [schema.items, schema.additionalProperties, ...Object.values(schema.patternProperties ?? {})]) yield* strings(child, [...path, '*']);
  for (const child of [schema.anyOf, schema.oneOf, schema.allOf].flatMap((list) => list ?? [])) yield* strings(child, path);
}

// A reference whose protocol package is not loaded stays as the value, and its text then is the key or the pepper.
test('the schema of a secret refuses a reference that nothing resolved', () => {
  const open = schemas.flatMap(({ schema, path }) => [...strings(schema, path)]).filter((s) => SECRET.test(s.path.findLast((key) => key !== '*')) && !refuses(s.schema));

  check(new Map(open.map((s) => [s.path.join('.'), `accepts ${REFERENCE}`])), KNOWN_SECRETS, "add `not: { pattern: '^[a-zA-Z0-9-]+://' }`, as teams.invitations.secret has");
});

/** Whether the schema lists the path. An object without `properties` says nothing of its keys, so any key is fine there. */
function declares(schema, [key, ...rest]) {
  if (key === undefined || !schema?.properties) return true;
  if (Object.hasOwn(schema.properties, key)) return declares(schema.properties[key], rest);
  return Boolean(schema.additionalProperties);
}
const startsWith = (path, prefix) => prefix.every((key, i) => key === path[i]);

test('every configuration path that code reads is a key of a schema', () => {
  const reads = [
    ...fragments.flatMap(({ package: { name }, configUsages }) => configUsages.map(({ path, source }) => [path, `${name} ${source.file}:${source.line}`])),
    ...built.flatMap(({ path, text }) => [...text.matchAll(/\bcfg\((['"])(.+?)\1/g)].map((m) => [m[2], path])),
  ].filter(([path]) => !path.startsWith('process.env'));
  const missing = reads.filter(([name]) => {
    const keys = name.split('.');
    return !schemas.some(({ schema, path }) => startsWith(path, keys) || (startsWith(keys, path) && declares(schema, keys.slice(path.length))));
  });

  check(new Map(missing), KNOWN_UNDECLARED, 'add the key to the schema of the package that reads it, or correct the path: it reads `undefined` today');
});

test('the manifest lists every schema that a package registers', () => {
  const listed = new Set(fragments.flatMap(({ configModules }) => configModules.map(({ schemaId }) => schemaId)));
  const unseen = schemas.filter(({ schema }) => !listed.has(schema.$id)).map(({ schema, path }) => [schema.$id, path.join('.')]);

  check(new Map(unseen), KNOWN_UNSEEN, 'pass a literal with `$id` and `$configurationModule` to registerConfigurationSchemaAtImport() at the top level of its module, one call for each schema');
});
