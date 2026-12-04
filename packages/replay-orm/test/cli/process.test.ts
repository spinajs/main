import { expect } from 'chai';
import { spawnSync } from 'node:child_process';
import type { SpawnSyncReturns } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import 'mocha';

const PACKAGES = fileURLToPath(new URL('../../..', import.meta.url));

// The application's own CLI file: a CLI process loads no entry, so its ORM driver and its domain's parts load here.
const APP_CLI = `import '@spinajs/orm-sqlite';
import { DI } from '@spinajs/di';
import { Connection, Migration, Model, ModelBase, OrmMigration, Primary } from '@spinajs/orm';
import { HistoryCoverage, registerHistory } from '@spinajs/orm-history';
import { RecordingSource, Replayer, StateSource } from '@spinajs/replay';

// r1 replays to the outcome it recorded, r2 does not; s1 is a recording of the domain slow.
const RECORDED = { r1: 0, r2: 1, s1: 0 };

// A table the application tracks: an application's boot of the Orm records its coverage.
class ReplayCliNote extends ModelBase {}
Primary()(ReplayCliNote.prototype, 'id');
Model('rp02_note')(ReplayCliNote);
Connection('default')(ReplayCliNote);
registerHistory(ReplayCliNote);

class ReplayCliNote_2026_11_26_00_00_00 extends OrmMigration {
  async up(connection) {
    await connection.schema().createTable('rp02_note', (t) => {
      t.int('id').primaryKey();
    });
  }
  async down(connection) {
    await connection.schema().dropTable('rp02_note');
  }
}
Migration('default')(ReplayCliNote_2026_11_26_00_00_00);

class DocRecordings extends RecordingSource {
  domain = 'docs';
  async load(id) {
    const at = new Date();
    return Object.hasOwn(RECORDED, id) ? { id, domain: this.domain, at, now: at, durationMs: 0, outcome: RECORDED[id], versions: {}, payload: {} } : undefined;
  }
}

class SlowRecordings extends DocRecordings {
  domain = 'slow';
}

// A replayer stuck on a read that ignores its signal: it never settles and keeps the event loop busy.
class Slow extends Replayer {
  domain = 'slow';
  replay() {
    setInterval(() => undefined, 1000);
    return new Promise(() => undefined);
  }
}

// The view a replayer gets is the service's wrapper, so the state source is named from the registry: the service uses the only one.
class Docs extends Replayer {
  domain = 'docs';
  async replay(_recording, view) {
    // since() waits for a recording in flight, so a row the boot of this process wrote is seen here.
    const covered = (await DI.resolve(HistoryCoverage).since('history', 'default', 'rp02_note')) !== undefined;
    const sources = (await DI.resolve(Array.ofType(StateSource))).map((s) => s.constructor.name);
    // Imported here, not at the top: a top-level import of the index would hide a command file that does not load it.
    const { declareReplayState } = await import('@spinajs/replay-orm');
    declareReplayState(ReplayCliNote);
    // One read through the view, on the Orm the command booted as a migration tool.
    const state = [...(await view.keys('rp02_note', ['1']))];
    return { outcome: 0, missing: [], divergences: [], evidence: 'outcome', tree: { sources, covered, state } };
  }
}

DI.register(DocRecordings).as(RecordingSource);
DI.register(Docs).as(Replayer);
DI.register(SlowRecordings).as(RecordingSource);
DI.register(Slow).as(Replayer);
`;

// A file database the seed migrates as a migration tool: the bin's two boot checks run against it with their defaults.
const configOf = (file: string): Record<string, unknown> => ({
  logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
  db: { DefaultConnection: 'default', Connections: [{ Driver: 'orm-driver-sqlite', Name: 'default', Filename: file }] },
});

/**
 * "migrate" applies the migrations of every file a spinajs process loads; "coverage" prints the entities of
 * history_coverage. Both boot as a migration tool, which records no coverage.
 */
const SEED = `
const { existsSync, readdirSync } = await import('node:fs');
const { join } = await import('node:path');
const { pathToFileURL } = await import('node:url');
const { Bootstrapper, DI } = await import('@spinajs/di');
const { Configuration } = await import('@spinajs/configuration');
for (const b of DI.resolve(Array.ofType(Bootstrapper))) await b.bootstrap();
const config = await DI.resolve(Configuration);
for (const dir of config.get('system.dirs.cli', [])) {
  if (!existsSync(dir)) continue;
  for (const f of readdirSync(dir, { recursive: true })) if (String(f).endsWith('.js')) await import(pathToFileURL(join(dir, String(f))).href);
}
const { migrateTestDatabase } = await import('@spinajs/orm/testing');
const { orm } = await migrateTestDatabase();
if (process.env.REPLAY_CLI_MODE === 'coverage') {
  const rows = await orm.Connections.get('default').select().from('history_coverage');
  process.stdout.write('\\n' + JSON.stringify(rows.map((r) => r.entity)) + '\\n');
}
await orm.dispose();
process.exit(0);
`;

interface Manifest {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly peerDependenciesMeta?: Readonly<Record<string, { readonly optional?: boolean }>>;
}

/** The `@spinajs` packages an application that installs `roots` gets, as npm would put them into its node_modules. */
function installed(roots: readonly string[]): string[] {
  const seen = new Set<string>();
  const todo = [...roots];
  for (let pkg = todo.pop(); pkg !== undefined; pkg = todo.pop()) {
    if (seen.has(pkg)) continue;
    seen.add(pkg);
    const m = JSON.parse(readFileSync(join(PACKAGES, pkg, 'package.json'), 'utf8')) as Manifest;
    const peers = Object.keys(m.peerDependencies ?? {}).filter((p) => m.peerDependenciesMeta?.[p]?.optional !== true);
    for (const dep of [...Object.keys(m.dependencies ?? {}), ...peers]) if (dep.startsWith('@spinajs/')) todo.push(dep.slice('@spinajs/'.length));
  }
  return [...seen];
}

describe('spinajs replay in a process of its own', function () {
  this.timeout(180_000);

  let app = '';
  const links: string[] = [];

  const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
    // The spinajs bin keeps Node's compile cache in the user's profile; the test writes only inside the repository.
    const e: NodeJS.ProcessEnv = { ...process.env, NODE_DISABLE_COMPILE_CACHE: '1', ...extra };
    // This process runs under ts-node and may have set the repository as the workspace root; an application has neither.
    delete e.NODE_OPTIONS;
    delete e.WORKSPACE_ROOT_PATH;
    return e;
  };
  const spinajs = (...args: string[]): SpawnSyncReturns<string> =>
    spawnSync(process.execPath, [join(app, 'node_modules', '@spinajs', 'cli', 'lib', 'cli.js'), 'replay', ...args], { cwd: app, encoding: 'utf8', env: env(), timeout: 60_000 });
  const reportOf = (r: SpawnSyncReturns<string>): unknown => JSON.parse(r.stdout.slice(r.stdout.search(/^\{/m)));
  /** The last line the seed printed. */
  const seed = (mode: 'migrate' | 'coverage'): string => {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', SEED], { cwd: app, encoding: 'utf8', env: env({ REPLAY_CLI_MODE: mode }), timeout: 60_000 });
    expect(r.status, `${mode}: ${r.stderr}`).to.equal(0);
    return r.stdout.trim().split('\n').at(-1) ?? '';
  };
  const covered = (): string[] => {
    const entities = JSON.parse(seed('coverage')) as string[];
    return entities.sort();
  };

  before(() => {
    // Inside this package's ignored node_modules, not the system temp folder; "workspaces" makes the folder a workspace
    // root, so the configuration looks for package configs in its own node_modules only, as in an application.
    const cache = join(PACKAGES, 'replay-orm', 'node_modules', '.cache');
    mkdirSync(cache, { recursive: true });
    // A run killed before its `after` left a folder whose junctions reach the repository's packages: unlink them one
    // by one first, and delete the folder only when none is left. A failed unlink stops the test.
    for (const stale of readdirSync(cache).filter((n) => n.startsWith('replay-cli-'))) {
      const scope = join(cache, stale, 'node_modules', '@spinajs');
      for (const name of existsSync(scope) ? readdirSync(scope) : []) if (lstatSync(join(scope, name)).isSymbolicLink()) unlinkSync(join(scope, name));
      if (existsSync(scope) && readdirSync(scope).length > 0) throw new Error(`replay-cli: ${scope} still holds entries that are not links; remove them by hand`);
      rmSync(join(cache, stale), { recursive: true, force: true });
    }
    app = mkdtempSync(join(cache, 'replay-cli-'));
    mkdirSync(join(app, 'node_modules', '@spinajs'), { recursive: true });
    for (const pkg of installed(['cli', 'orm-sqlite', 'replay-orm'])) {
      const link = join(app, 'node_modules', '@spinajs', pkg);
      symlinkSync(join(PACKAGES, pkg), link, 'junction');
      links.push(link);
    }
    for (const dir of ['config', 'cli']) mkdirSync(join(app, dir));
    writeFileSync(join(app, 'package.json'), '{ "name": "replay-cli-app", "private": true, "type": "module", "workspaces": [] }\n');
    writeFileSync(join(app, 'config', 'app.js'), `export default ${JSON.stringify({ ...configOf(join(app, 'app.sqlite')), replay: { domains: { slow: { timeoutMs: 200 } } }, system: { dirs: { cli: [join(app, 'cli')] } } })};\n`);
    writeFileSync(join(app, 'cli', 'app.js'), APP_CLI);
    seed('migrate');
  });

  after(() => {
    // Each junction is unlinked before the folder goes: a recursive removal must never reach a package of the repository.
    for (const link of links) unlinkSync(link);
    if (app !== '') rmSync(app, { recursive: true, force: true });
  });

  // The command boots as a reader, so no part of its process records coverage.
  it('replays a recording of the application domain through the state source of replay-orm, and records no coverage', () => {
    expect(covered()).to.deep.equal([]);
    const r = spinajs('docs', 'r1', '--format', 'json');
    expect(r.status, r.stderr).to.equal(0);
    expect(reportOf(r)).to.deep.equal({ id: 'r1', domain: 'docs', replay: 'faithful', evidence: 'outcome', missing: [], divergences: [], tree: { sources: ['HistoryStateSource'], covered: false, state: [['1', { known: false, reason: 'the rp02_note history starts nowhere (not covered)' }]] } });
    expect(covered()).to.deep.equal([]);
  });

  it('takes --fail-on and --max-changes under the names commander gives them', () => {
    const divergent = spinajs('docs', 'r2', '--format', 'json', '--fail-on', 'never', '--max-changes', '50');
    expect(divergent.status, divergent.stderr).to.equal(0);
    expect(reportOf(divergent)).to.have.property('replay', 'divergent');
    const refused = spinajs('docs', 'r1', '--max-changes', 'many');
    expect(refused.status).to.equal(1);
    expect(refused.stderr).to.include('replay: --max-changes must be a positive integer, not many');
  });

  it('fails with the service message for a domain no loaded file registers', () => {
    const r = spinajs('nodomain', 'r1');
    expect(r.status).to.equal(1);
    expect(r.stderr).to.include('replay: no RecordingSource is registered for the domain nodomain');
  });

  // The service answers at the timeout without the replayer, whose work goes on.
  it('prints a replay stopped at timeoutMs as such and ends, although its replayer never settles', () => {
    const r = spinajs('slow', 's1');
    expect(r.signal, 'the process did not end after its report').to.equal(null);
    expect(r.status, r.stderr).to.equal(1);
    expect(r.stdout).to.include('unreplayable\n').and.include('  timeout: the replay ran past timeoutMs 200\n').and.include('raise replay.domains.slow.timeoutMs (else replay.timeoutMs)');
    expect(r.stderr).to.include('replay: the recording is unreplayable (--fail-on divergent)');
  });
});
