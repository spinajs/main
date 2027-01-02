import { expect } from 'chai';
import { spawnSync } from 'node:child_process';
import type { SpawnSyncReturns } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import 'mocha';
import ts from 'typescript';

import type { ReplayReport } from '@spinajs/authz';

const PKG_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const PACKAGES = join(PKG_ROOT, '..');

const TUPLE_DECISION = '0190c5f0-0000-7000-8000-0000000005a1';
const COLUMN_DECISION = '0190c5f0-0000-7000-8000-0000000005a2';

/** `doc:edit` through a stored tuple; `doc:read` through the `@Parent` column of the doc and a stored tuple on its folder. */
const IR = {
  version: 1,
  types: {
    user: { relations: {}, permissions: {} },
    folder: { relations: { viewer: { allowed: ['user'], source: { kind: 'tuples', store: 'authz_rebac_tuple' } } }, permissions: {} },
    doc: {
      relations: {
        editor: { allowed: ['user'], source: { kind: 'tuples', store: 'authz_rebac_tuple' } },
        parent: { allowed: ['folder'], source: { kind: 'column', model: 'ReplayCliDoc', column: 'folder_id' } },
      },
      permissions: { edit: { computed: 'editor' }, read: { tupleToUserset: { tupleset: 'parent', computed: 'viewer' } } },
    },
  },
  permissions: {
    'doc:edit': { type: 'doc', relation: 'edit', list: false, source: { origin: 'test' } },
    'doc:read': { type: 'doc', relation: 'read', list: false, source: { origin: 'test' } },
  },
  caveats: {},
  combine: { default: { algorithm: 'deny-overrides' } },
  principal: { ceiling: false, delegation: false, ancestry: 'parent', roles: {} },
  opaque: [],
};

const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] };

// The application's own CLI file holds what its entry imports: a CLI process loads no entry (docs/authz-replay, Setup).
const APP_CLI = `import '@spinajs/orm-sqlite';
import '@spinajs/authz-replay';
import '../models/doc.js';
`;

// The store subpath sits in a second file of the folder, so that a case can take it away.
const APP_STORES = `import '@spinajs/authz-replay/rebac';
`;

// The decorators are called in the order TypeScript applies them: the file compiles without decorator settings.
const APP_MODEL = `import { Connection, Migration, Model, ModelBase, OrmMigration, Primary } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { AccessResource, Parent } from '@spinajs/authz-orm';

export class ReplayCliDoc extends ModelBase {}
Primary()(ReplayCliDoc.prototype, 'id');
Parent('folder')(ReplayCliDoc.prototype, 'folder_id');
Model('rp05_doc')(ReplayCliDoc);
Connection('default')(ReplayCliDoc);
AccessResource('doc')(ReplayCliDoc);

export class ReplayCliDoc_2026_11_26_00_00_00 extends OrmMigration {
  async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('rp05_doc', (t) => {
      t.string('id', 36).notNull().primaryKey();
      t.string('folder_id', 36);
    });
  }

  async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('rp05_doc');
  }
}
Migration('default')(ReplayCliDoc_2026_11_26_00_00_00);
`;

/**
 * The child processes around the bin. "migrate" loads what a spinajs process loads (every file of system.dirs.cli) and
 * migrates as a migration tool, which records no coverage. "write" boots as the application does (its boot records the
 * coverage), writes and logs two decisions. "coverage" deletes the coverage rows of REPLAY_CLI_UNCOVER and prints the
 * entities left, booted as a migration tool so that it writes no row itself.
 */
const SEED = `
const { existsSync, readdirSync } = await import('node:fs');
const { join } = await import('node:path');
const { pathToFileURL } = await import('node:url');
const { Bootstrapper, DI } = await import('@spinajs/di');
const { Configuration } = await import('@spinajs/configuration');
for (const b of DI.resolve(Array.ofType(Bootstrapper))) await b.bootstrap();
const config = await DI.resolve(Configuration);
const local = (...parts) => pathToFileURL(join(process.cwd(), ...parts)).href;
const mode = process.env.REPLAY_CLI_MODE;
if (mode === 'migrate' || mode === 'coverage') {
  if (mode === 'migrate') {
    for (const dir of config.get('system.dirs.cli', [])) {
      if (!existsSync(dir)) continue;
      for (const f of readdirSync(dir, { recursive: true })) if (String(f).endsWith('.js')) await import(pathToFileURL(join(dir, String(f))).href);
    }
    // The command files of authz-rbac (a dir of system.dirs.cli) register its records; its migrations come with its index.
    await import('@spinajs/authz-rbac');
  } else await import(local('lib', 'cli', 'app.js'));
  const { migrateTestDatabase } = await import('@spinajs/orm/testing');
  const { orm } = await migrateTestDatabase();
  if (mode === 'coverage') {
    const driver = orm.Connections.get('default');
    if (process.env.REPLAY_CLI_UNCOVER) await driver.del().from('history_coverage').where({ entity: process.env.REPLAY_CLI_UNCOVER });
    const rows = await driver.select().from('history_coverage');
    process.stdout.write('\\n' + JSON.stringify(rows.map((r) => r.entity)) + '\\n');
  }
  await orm.dispose();
  process.exit(0);
}
await import(local('lib', 'cli', 'app.js'));
await import(local('lib', 'cli', 'stores.js'));
const { Orm } = await import('@spinajs/orm');
const { SYSTEM, runWithPrincipal } = await import('@spinajs/authz');
const { DbTupleStore } = await import('@spinajs/authz-rebac');
const { DbDecisionLog } = await import('@spinajs/authz-orm/audit');
const { Log } = await import('@spinajs/log');
const { recordPolicyVersion } = await import('@spinajs/authz-orm/changelog');
const { canonicalize, policyHash } = await import('@spinajs/authz-ir');
const { ReplayCliDoc } = await import(local('lib', 'models', 'doc.js'));
const pause = () => new Promise((resolve) => setTimeout(resolve, 300));
await DI.resolve(Orm);
await pause();
const user = { type: 'user', id: 'u1' };
await runWithPrincipal(SYSTEM, async () => {
  await new DbTupleStore().write([
    { object: { type: 'doc', id: 'd1' }, relation: 'editor', subject: user },
    { object: { type: 'folder', id: 'f1' }, relation: 'viewer', subject: user },
  ], [], { type: 'user', id: 'root' });
  await new ReplayCliDoc({ id: 'd2', folder_id: 'f1' }).insert();
});
await pause();
const ir = JSON.parse(process.env.REPLAY_CLI_IR);
const hash = policyHash(ir);
const at = new Date().toISOString();
const record = (id, permission, resource) => ({ id, at, loggedAt: at, durationMs: 5, domain: 'root', principal: 'user:u1', permission, resource, allowed: true, cached: false, policyHash: hash, modelVersions: {}, inputsHash: 'h', facts: { principal: user } });
const errors = [];
DI.resolve(Log, ['authz-decision-log']).error = (e) => void errors.push(e);
await runWithPrincipal(SYSTEM, async () => {
  await recordPolicyVersion(hash, canonicalize(ir));
  await new DbDecisionLog().write([
    record(process.env.REPLAY_CLI_TUPLE, 'doc:edit', { type: 'doc', id: 'd1' }),
    record(process.env.REPLAY_CLI_COLUMN, 'doc:read', { type: 'doc', id: 'd2' }),
  ]);
});
if (errors.length > 0) throw errors[0];
await DI.get(Orm)?.dispose();
process.exit(0);
`;

interface Manifest {
  readonly version: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly peerDependenciesMeta?: Readonly<Record<string, { readonly optional?: boolean }>>;
}

function manifestOf(pkg: string): Manifest {
  const manifest: Manifest = JSON.parse(readFileSync(join(PACKAGES, pkg, 'package.json'), 'utf8'));
  return manifest;
}

/** The `@spinajs` packages an application that installs `roots` gets, as npm would put them into its node_modules. */
function installed(roots: readonly string[]): string[] {
  const seen = new Set<string>();
  const todo = [...roots];
  for (let pkg = todo.pop(); pkg !== undefined; pkg = todo.pop()) {
    if (seen.has(pkg)) continue;
    seen.add(pkg);
    const m = manifestOf(pkg);
    const peers = Object.keys(m.peerDependencies ?? {}).filter((p) => m.peerDependenciesMeta?.[p]?.optional !== true);
    for (const dep of [...Object.keys(m.dependencies ?? {}), ...peers]) if (dep.startsWith('@spinajs/')) todo.push(dep.slice('@spinajs/'.length));
  }
  return [...seen].sort();
}

const STORES = Object.keys(manifestOf('authz-replay').peerDependenciesMeta ?? {}).map((p) => p.slice('@spinajs/'.length));
// The store packages the application of the fifth case has not installed: every one but the store the decisions read.
const ABSENT = STORES.filter((s) => s !== 'authz-rebac');

/**
 * Refuses a bare import of an absent package as Node does for one that is not installed. A junction alone cannot: every
 * bare import of a linked package resolves from its real path, through the repository's node_modules.
 */
function absentHook(absent: readonly string[]): string {
  const hooks = [
    `const absent = ${JSON.stringify(absent.map((s) => `@spinajs/${s}`))};`,
    'export async function resolve(specifier, context, next) {',
    "  if (absent.some((p) => specifier === p || specifier.startsWith(p + '/'))) throw Object.assign(new Error(`Cannot find package '${specifier}' imported from ${context.parentURL}`), { code: 'ERR_MODULE_NOT_FOUND' });",
    '  return next(specifier, context);',
    '}',
  ].join('\n');
  return `import { register } from 'node:module';\nregister(${JSON.stringify(`data:text/javascript,${encodeURIComponent(hooks)}`)});\n`;
}

interface RunOptions {
  readonly manifest?: boolean;
  readonly absent?: boolean;
}

describe('spinajs authz:replay in a process of its own', function () {
  this.timeout(600_000);

  let app = '';
  const links = new Map<string, string>();

  const env = (extra: Record<string, string>): NodeJS.ProcessEnv => {
    const e: NodeJS.ProcessEnv = { ...process.env, ...extra };
    // This process runs under ts-node and may have set the repository as the workspace root; an application has neither.
    delete e.NODE_OPTIONS;
    delete e.WORKSPACE_ROOT_PATH;
    return e;
  };
  const run = (args: readonly string[], extra: Record<string, string> = {}): SpawnSyncReturns<string> => spawnSync(process.execPath, args, { cwd: app, encoding: 'utf8', env: env(extra) });
  const succeeded = (r: SpawnSyncReturns<string>): void => {
    expect(r.status, `${r.stdout}\n${r.stderr}`).to.equal(0);
  };
  /** The last line the child printed. */
  const seed = (mode: 'migrate' | 'write' | 'coverage', extra: Record<string, string> = {}): string => {
    const r = run(['--input-type=module', '-e', SEED], { REPLAY_CLI_MODE: mode, REPLAY_CLI_IR: JSON.stringify(IR), REPLAY_CLI_TUPLE: TUPLE_DECISION, REPLAY_CLI_COLUMN: COLUMN_DECISION, ...extra });
    expect(r.status, `${mode}: ${r.stderr}`).to.equal(0);
    return r.stdout.trim().split('\n').at(-1) ?? '';
  };
  const covered = (uncover?: string): string[] => {
    const entities: string[] = JSON.parse(seed('coverage', uncover === undefined ? {} : { REPLAY_CLI_UNCOVER: uncover }));
    return entities.sort();
  };
  const spinajs = (args: readonly string[], o: RunOptions = {}): SpawnSyncReturns<string> =>
    run(
      [...(o.absent === true ? ['--import', pathToFileURL(join(app, 'absent.mjs')).href] : []), join(app, 'node_modules', '@spinajs', 'cli', 'lib', 'cli.js'), ...args],
      o.manifest === true ? { SPINAJS_MANIFEST_MODE: 'require', SPINAJS_MANIFEST: join(app, 'app.manifest.json') } : {},
    );
  const replay = (id: string, o: RunOptions = {}): ReplayReport => {
    const r = spinajs(['authz:replay', id, '--format', 'json', '--fail-on', 'never'], o);
    succeeded(r);
    const report: ReplayReport = JSON.parse(r.stdout.slice(r.stdout.search(/^\{/m)));
    return report;
  };
  const known = (report: ReplayReport, kind: string): number => report.reads.filter((read) => read.kind === kind && read.origin !== 'gap').length;
  const faithful = (report: ReplayReport): void => {
    expect(report.replay, JSON.stringify(report.missing)).to.equal('faithful');
    expect(report.missing).to.deep.equal([]);
  };
  /** The gap of a store no part of the process replays names the store and the import it lacks. */
  const namesTheStore = (report: ReplayReport): void => {
    expect(report.replay).to.equal('unreplayable');
    const reasons = report.missing.filter((m) => m.input === 'relation').map((m) => m.reason);
    expect(reasons, JSON.stringify(report.missing)).to.have.length.greaterThan(0);
    for (const reason of reasons) {
      expect(reason).to.match(/^no part of this process replays the store authz_rebac_tuple: import the @spinajs\/authz-replay subpath of the package that keeps it \(one of /);
      expect(reason).to.include('@spinajs/authz-replay/rebac').and.to.include('a spinajs command loads it from a file of system.dirs.cli');
    }
  };
  /** A source file of the application and what `tsc` emits for it, without a type check. */
  const source = (file: string, text: string): void => {
    const from = join(app, 'src', file);
    const to = join(app, 'lib', file.replace(/\.ts$/, '.js'));
    for (const f of [from, to]) mkdirSync(dirname(f), { recursive: true });
    writeFileSync(from, text);
    writeFileSync(to, ts.transpileModule(text, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText);
  };
  const withoutStores = <T>(fn: () => T): T => {
    const files = [join(app, 'src', 'cli', 'stores.ts'), join(app, 'lib', 'cli', 'stores.js')];
    for (const f of files) renameSync(f, `${f}.off`);
    try {
      return fn();
    } finally {
      for (const f of files) renameSync(`${f}.off`, f);
    }
  };
  const link = (pkg: string): void => {
    const at = join(app, 'node_modules', '@spinajs', pkg);
    symlinkSync(join(PACKAGES, pkg), at, 'junction');
    links.set(pkg, at);
  };
  const unlink = (pkg: string): void => {
    const at = links.get(pkg);
    if (at !== undefined) unlinkSync(at);
    links.delete(pkg);
  };

  before(() => {
    app = mkdtempSync(join(tmpdir(), 'spinajs-authz-replay-cli-'));
    mkdirSync(join(app, 'node_modules', '@spinajs'), { recursive: true });
    // `compiler` and `orm-cli` bring `spinajs build` and `spinajs migrate-up` for the cases under a manifest.
    const roots = ['cli', 'compiler', 'orm-cli', 'orm-sqlite', 'authz-replay', ...STORES];
    for (const pkg of installed(roots)) link(pkg);
    mkdirSync(join(app, 'config'));
    const config = {
      logger: SILENT,
      db: {
        DefaultConnection: 'default',
        Connections: [{ Driver: 'orm-driver-sqlite', Name: 'default', Filename: join(app, 'app.sqlite') }],
        Aliases: { 'authz-audit': 'default' },
      },
      replay: { domains: { authz: { clockSkewMs: 10, commitLagMs: 40 } } },
      system: { dirs: { cli: [join(app, 'lib', 'cli')] } },
    };
    // `spinajs build` takes the fragments of the packages the application depends on.
    const dependencies = Object.fromEntries(roots.map((pkg) => [`@spinajs/${pkg}`, manifestOf(pkg).version]));
    writeFileSync(join(app, 'package.json'), `${JSON.stringify({ name: 'replay-cli-app', version: '1.0.0', private: true, type: 'module', dependencies }, null, 2)}\n`);
    writeFileSync(join(app, 'tsconfig.json'), `${JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', rootDir: 'src', outDir: 'lib', skipLibCheck: true }, include: ['src'] }, null, 2)}\n`);
    writeFileSync(join(app, 'config', 'app.js'), `export default ${JSON.stringify(config)};\n`);
    writeFileSync(join(app, 'absent.mjs'), absentHook(ABSENT));
    source('cli/app.ts', APP_CLI);
    source('cli/stores.ts', APP_STORES);
    source('models/doc.ts', APP_MODEL);
    seed('migrate');
    seed('write');
  });

  after(() => {
    // Each junction is unlinked before the folder goes: a recursive removal must never reach a package of the repository.
    for (const pkg of [...links.keys()]) unlink(pkg);
    if (app !== '') rmSync(app, { recursive: true, force: true });
  });

  it('replays a decision that read a tuple faithful, the tuple known from the history', () => {
    const report = replay(TUPLE_DECISION);
    faithful(report);
    expect(known(report, 'tuple')).to.be.greaterThan(0);
  });

  it('replays a decision that read a @Parent column faithful, the column and the folder tuple known', () => {
    const report = replay(COLUMN_DECISION);
    faithful(report);
    expect(known(report, 'column')).to.be.greaterThan(0);
    expect(known(report, 'tuple')).to.be.greaterThan(0);
  });

  it('fails, instead of replaying with the default, when a replay.* key is misspelt', () => {
    const typo = join(app, 'config', 'typo.js');
    writeFileSync(typo, 'export default { replay: { domains: { authz: { maxChange: 1 } } } };\n');
    try {
      const r = spinajs(['authz:replay', TUPLE_DECISION, '--format', 'json']);
      expect(r.status).to.not.equal(0);
      expect(r.stderr).to.include('maxChange');
      expect(r.stdout).to.not.match(/^\{/m);
    } finally {
      unlinkSync(typo);
    }
  });

  it('names the store and the import when the CLI file does not import its subpath', () => {
    namesTheStore(withoutStores(() => replay(TUPLE_DECISION)));
  });

  it('replays with the other store packages not installed: the command imports none of them', () => {
    for (const pkg of ABSENT) unlink(pkg);
    try {
      faithful(replay(TUPLE_DECISION, { absent: true }));
    } finally {
      for (const pkg of ABSENT) link(pkg);
    }
  });

  it('writes no coverage row: a table that has none still has none after the replay, and its read stays a gap', () => {
    const before = covered('rp05_doc');
    expect(before).to.include('authz_rebac_tuple').and.not.include('rp05_doc');
    expect(replay(COLUMN_DECISION).replay).to.equal('unreplayable');
    expect(covered()).to.deep.equal(before);
  });

  // Case 9 (fix pass 4): prepare() runs the boot guard by hand; mocha runs it before the cases under a manifest.
  it('fails, and prints no report, while a migration of the process is pending', () => {
    const pending = 'ReplayCliPending_2099_01_01_00_00_00';
    source(
      'cli/pending.ts',
      `import { Migration, OrmMigration } from '@spinajs/orm';
export class ${pending} extends OrmMigration {
  async up(): Promise<void> {}
  async down(): Promise<void> {}
}
Migration('default')(${pending});
`,
    );
    try {
      const r = spinajs(['authz:replay', TUPLE_DECISION, '--format', 'json']);
      expect(r.status).to.not.equal(0);
      expect(r.stderr).to.include(`Database is not migrated: 1 pending migration(s) on connection default (${pending})`);
      expect(r.stdout).to.not.match(/^\{/m);
    } finally {
      for (const f of [join(app, 'src', 'cli', 'pending.ts'), join(app, 'lib', 'cli', 'pending.js')]) unlinkSync(f);
    }
  });

  describe('under a manifest', () => {
    before(() => {
      // Built before the store file existed: an application that added an import and did not build again.
      withoutStores(() => succeeded(spinajs(['build'])));
      succeeded(spinajs(['migrate-up'], { manifest: true }));
    });

    it('a manifest built before the CLI file imported the store: the gap names the store and the import', () => {
      namesTheStore(replay(TUPLE_DECISION, { manifest: true }));
    });

    it('a manifest built after it: the tuple read replays faithful', () => {
      succeeded(spinajs(['build']));
      faithful(replay(TUPLE_DECISION, { manifest: true }));
    });
  });
});
