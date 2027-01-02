import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8');

/** Command files that reached a model before this check existed. Take a repaired one off the list, never add one. */
const KNOWN = [
  'packages/email/src/cli/EmailSrv.ts',
  'packages/email/src/cli/SendEmail.ts',
  'packages/http-lazy-file-uploader/src/cli/ProcessFiles.ts',
  'packages/scheduler/src/cli/SchedulerCancelCommand.ts',
  'packages/scheduler/src/cli/SchedulerErrorsCommand.ts',
  'packages/scheduler/src/cli/SchedulerErrorsResolveCommand.ts',
  'packages/scheduler/src/cli/SchedulerListCommand.ts',
  'packages/scheduler/src/cli/SchedulerPauseCommand.ts',
  'packages/scheduler/src/cli/SchedulerPruneCommand.ts',
  'packages/scheduler/src/cli/SchedulerResumeCommand.ts',
  'packages/scheduler/src/cli/SchedulerRetryCommand.ts',
  'packages/scheduler/src/cli/SchedulerRunCommand.ts',
  'packages/scheduler/src/cli/SchedulerRunShowCommand.ts',
  'packages/scheduler/src/cli/SchedulerRunsCommand.ts',
  'packages/scheduler/src/cli/SchedulerShowCommand.ts',
  'packages/tenancy-orm/src/cli/commands/tenant-create.ts',
  'packages/tenancy-orm/src/cli/commands/tenant-delete.ts',
  'packages/tenancy-orm/src/cli/commands/tenant-export.ts',
  'packages/tenancy-orm/src/cli/commands/tenant-list.ts',
  'packages/tenancy-orm/src/cli/commands/tenant-migrate-resolve.ts',
  'packages/tenancy-orm/src/cli/commands/tenant-migrate.ts',
  'packages/tenancy-orm/src/cli/commands/tenant-resume.ts',
  'packages/tenancy-orm/src/cli/commands/tenant-suspend.ts',
  'packages/upload/src/cli/UploadSweep.ts',
  'packages/users/src/cli/ActivateUser.ts',
  'packages/users/src/cli/BanUser.ts',
  'packages/users/src/cli/CreateUser.ts',
  'packages/users/src/cli/DeleteUser.ts',
  'packages/users/src/cli/FindUser.ts',
];

const entryOf = (entry) => (typeof entry === 'string' ? entry : entryOf(entry.node ?? entry.import ?? entry.default));

/** The built file a static import of a repository file leads to; undefined outside the repository. */
function target(specifier, from) {
  if (specifier.startsWith('.')) return posix.join(posix.dirname(from), specifier);
  const [, name, subpath = ''] = /^@spinajs\/([^/]+)(\/.*)?$/.exec(specifier) ?? [];
  if (!name || !existsSync(join(root, `packages/${name}`))) return undefined;
  const { exports, main } = JSON.parse(read(`packages/${name}/package.json`));
  return posix.join(`packages/${name}`, entryOf(exports?.[`.${subpath}`] ?? exports ?? main));
}

const files = new Map();
/** What a built file imports, and whether it registers a model. Built, because the compiler has taken out the imports that are only types. */
function file(path) {
  if (!files.has(path)) {
    const text = read(path);
    const specifiers = ts.createSourceFile(path, text, ts.ScriptTarget.Latest).statements.flatMap((s) => ((ts.isImportDeclaration(s) || ts.isExportDeclaration(s)) && s.moduleSpecifier ? [s.moduleSpecifier.text] : []));
    files.set(path, { imports: specifiers.map((s) => target(s, path)).filter((p) => p?.endsWith('.js')), isModel: /^ {4}Model\(/m.test(text) });
  }
  return files.get(path);
}

/** The shortest import chain from a file to a model, or undefined. */
function chainToModel(start) {
  const chains = [[start]];
  const seen = new Set([start]);
  for (const chain of chains) {
    if (file(chain[0]).isModel) return chain.reverse().join(' -> ');
    for (const next of file(chain[0]).imports.filter((p) => !seen.has(p))) {
      seen.add(next);
      chains.push([next, ...chain]);
    }
  }
  return undefined;
}

// Every `spinajs` run imports every command file, and a model registers itself at import: `migrate-up` then asks for its table.
test('a command file reaches no model through its static imports', () => {
  const commands = globSync('packages/*/lib/**/cli/**/*.js', { cwd: root }).map((p) => p.replaceAll('\\', '/')).filter((p) => /^ {4}Command\(/m.test(read(p)));
  assert.ok(commands.length > 0, 'no built command file: run `npm run build` first');

  const chains = new Map(commands.map((p) => [p.replace('/lib/', '/src/').replace(/\.js$/, '.ts'), chainToModel(p)]).filter(([, chain]) => chain));

  assert.deepEqual([...chains].filter(([p]) => !KNOWN.includes(p)), [], 'import the service with `await import()` inside execute(), or only its type');
  assert.deepEqual(KNOWN.filter((p) => !chains.has(p)), [], 'repaired: take them off KNOWN');
});
