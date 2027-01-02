/**
 * A database that ran a migration never runs it again: an edit of its `up()` reaches new databases only.
 *
 * scripts/released-migrations.json holds a fingerprint of each released `up()`. After a release, on the published commit:
 *
 *   node scripts/__tests__/released-up-is-frozen.test.mjs --add
 *
 * It adds the migrations that are new in the release and changes no fingerprint that is there. Commit the file. Delete an
 * entry only together with its package.
 * Not seen: a constant or a function that `up()` uses, and an `up()` inherited from a base class.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { globSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../../', import.meta.url));
const list = join(root, 'scripts/released-migrations.json');
const released = JSON.parse(readFileSync(list, 'utf8'));

/** Changed after 3.0.30, before this check existed: the fingerprint of the `up()` they have now. Never add one. */
const CHANGED = {
  // No `authn_audit` table any more: docs/authn-orm/06-audit-sink.md says what to do with an old one.
  AuthnInitial_2026_10_02_00_00_00: '51efaa214747d9c8',
  // The index is no longer unique: AuthnTokenPreviousIndex_2026_12_31_00_00_00 does the same in an old database.
  AuthnTokenRotation_2026_10_21_00_00_00: '92f3e4f0a744d801',
};

/** The code without comments, white space, quote style and trailing commas. */
function tokens(node) {
  if (ts.isStringLiteralLike(node)) return [JSON.stringify(node.text)];
  const children = node.getChildren().filter((child) => !ts.isJSDoc(child));
  if (children.length === 0) return [node.getText()];
  return children.filter((child, i) => child.kind !== ts.SyntaxKind.CommaToken || i < children.length - 1).flatMap(tokens);
}

const isMigration = (node) => ts.isClassDeclaration(node) && ts.getDecorators(node)?.some(({ expression }) => ts.isCallExpression(expression) && expression.expression.getText() === 'Migration');

/** Class name and fingerprint of `up()` of each migration in a file. */
function fingerprints(text) {
  const ups = ts.createSourceFile('migration.ts', text, ts.ScriptTarget.Latest, true).statements.filter(isMigration).map((node) => [node.name.text, node.members.find((m) => m.name?.getText() === 'up')]);
  return ups.filter(([, up]) => up).map(([name, up]) => [name, createHash('sha256').update(tokens(up.body).join(' ')).digest('hex').slice(0, 16)]);
}

const sources = globSync('packages/*/src/**/*.ts', { cwd: root, exclude: ['packages/testing-orm/**'] }).map((path) => readFileSync(join(root, path), 'utf8'));
const current = Object.fromEntries(sources.filter((text) => text.includes('@Migration(')).flatMap(fingerprints));

if (process.argv.includes('--add')) writeFileSync(list, `${JSON.stringify(Object.fromEntries(Object.entries({ ...current, ...released }).sort()), null, 2)}\n`);

test('the up() of a released migration does not change', () => {
  const names = Object.keys(released);
  assert.deepEqual(names.filter((name) => !current[name]), [], 'a released migration is gone or renamed: bring it back');
  assert.deepEqual(names.filter((name) => current[name] !== (CHANGED[name] ?? released[name])), [], 'a released up() changed: undo that and write a new migration, `npx spinajs migrate-create -n <Name>`');
  assert.deepEqual(Object.keys(CHANGED).filter((name) => CHANGED[name] === released[name]), [], 'up() is the released one again: take it off CHANGED');
});

test('only a change of the code changes the fingerprint', () => {
  const migration = (body) => `@Migration('default') export class Orders_2026_01_01_00_00_00 extends OrmMigration { public async up(connection: OrmDriver) { ${body} } public async down() {} }`;
  const print = (body) => fingerprints(migration(body))[0][1];
  const before = print("await connection.schema().createTable('orders', (table) => { table.int('Id'); });");

  assert.equal(print('// orders\nawait connection\n.schema()\n.createTable("orders", (table) => {\n /** key */ table.int("Id");\n},);'), before);
  assert.notEqual(print("await connection.schema().createTable('orders', (table) => { table.bigint('Id'); });"), before);
});
