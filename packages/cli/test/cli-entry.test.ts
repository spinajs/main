import 'mocha';
import { expect } from 'chai';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const entry = fileURLToPath(new URL('../lib/cli.js', import.meta.url));
const cliPackage = fileURLToPath(new URL('..', import.meta.url));
const diPackage = fileURLToPath(new URL('../../di', import.meta.url));

const noStack = (text: string) => expect(text).to.not.match(/^\s+at /m);

// Any suite of this process that booted a Configuration has set WORKSPACE_ROOT_PATH to this repository
// (ensureWorkspaceRoot); inherited, it makes a cli started outside an application load the whole workspace.
const childEnv = (): NodeJS.ProcessEnv => ({ ...process.env, WORKSPACE_ROOT_PATH: undefined });

describe('the cli entry point', function () {
  this.timeout(30000);

  let cwd: string;
  const run = (...args: string[]) => spawnSync(process.execPath, [entry, ...args], { cwd, encoding: 'utf8', env: childEnv() });

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  describe('outside an application', () => {
    beforeEach(() => {
      cwd = mkdtempSync(join(tmpdir(), 'spinajs-cli-entry-'));
    });

    it('keeps --version working with no command to load', () => {
      const result = run('--version');
      expect(result.status, result.stderr).to.equal(0);
      expect(result.stdout.trim()).to.match(/^\d+\.\d+\.\d+/);
    });

    it('prints why it failed instead of exiting silently', () => {
      const result = run('no-such-command');
      expect(result.status).to.not.equal(0);
      expect(result.stderr).to.include('no-such-command');
      noStack(result.stderr);
    });

    it('refuses a command that needs an application, and says none was found', () => {
      const result = run('migrate', 'up');
      expect(result.status).to.not.equal(0);
      expect(result.stderr).to.include('no application found');
      expect(result.stderr).to.include('migrate');
      noStack(result.stderr);
    });

    it('prints a usage error with its help and no stack', () => {
      const result = run('--no-such-option');
      expect(result.status).to.not.equal(0);
      expect(result.stderr).to.include('--no-such-option');
      expect(result.stderr).to.include('Usage: spinajs');
      noStack(result.stderr);
    });
  });

  describe('compile cache', () => {
    let caches: string;
    const cacheRoot = () => join(caches, 'cache');
    const cacheDir = () => join(cacheRoot(), 'spinajs', 'compile-cache');
    // XDG_CACHE_HOME is the per-user cache root on POSIX, LOCALAPPDATA on Windows; the temp dir must stay unused.
    const start = (extra: NodeJS.ProcessEnv = {}) => {
      const tmp = join(cwd, 'tmp');
      mkdirSync(tmp, { recursive: true });
      const env: NodeJS.ProcessEnv = { ...childEnv(), TMPDIR: tmp, TMP: tmp, TEMP: tmp, XDG_CACHE_HOME: cacheRoot(), LOCALAPPDATA: cacheRoot(), ...extra };
      if (!('NODE_COMPILE_CACHE' in extra)) delete env.NODE_COMPILE_CACHE;
      if (!('NODE_DISABLE_COMPILE_CACHE' in extra)) delete env.NODE_DISABLE_COMPILE_CACHE;
      return spawnSync(process.execPath, [entry, '--version'], { cwd, encoding: 'utf8', env });
    };
    const filesIn = (dir: string) => (existsSync(dir) ? readdirSync(dir, { recursive: true }).length : 0);
    const startsAsUsual = (result: ReturnType<typeof start>) => {
      const reference = start({ NODE_DISABLE_COMPILE_CACHE: '1' });
      expect(result.status, result.stderr).to.equal(0);
      expect(result.stdout).to.equal(reference.stdout);
      expect(result.stderr).to.equal(reference.stderr);
    };

    beforeEach(() => {
      cwd = mkdtempSync(join(tmpdir(), 'spinajs-cli-cache-'));
      // not below os.tmpdir(): on Linux that is the shared /tmp, where no cache dir is accepted (see compileCacheDir)
      caches = mkdtempSync(join(homedir(), '.spinajs-cli-compile-cache-test-'));
    });

    afterEach(() => {
      rmSync(caches, { recursive: true, force: true });
    });

    it('keeps the compiled modules in the per-user cache dir, not in the shared temp dir', () => {
      const result = start();
      expect(result.status, result.stderr).to.equal(0);
      expect(filesIn(cacheDir())).to.be.greaterThan(1);
      expect(filesIn(join(cwd, 'tmp'))).to.equal(0);
    });

    it('keeps none with NODE_DISABLE_COMPILE_CACHE=1', () => {
      const result = start({ NODE_DISABLE_COMPILE_CACHE: '1' });
      expect(result.status, result.stderr).to.equal(0);
      expect(existsSync(cacheRoot())).to.equal(false);
      expect(filesIn(join(cwd, 'tmp'))).to.equal(0);
    });

    it('starts as usual when the cache dir cannot be created', () => {
      writeFileSync(cacheRoot(), '');
      startsAsUsual(start());
    });

    // Permission bits and owners: Windows keeps the per-user dir private through ACLs instead.
    if (process.platform !== 'win32') {
      it('leaves the cache off, and starts as usual, when other users can write to the cache dir', () => {
        mkdirSync(cacheDir(), { recursive: true, mode: 0o700 });
        chmodSync(cacheDir(), 0o777);
        startsAsUsual(start());
        expect(filesIn(cacheDir())).to.equal(0);
        expect(filesIn(join(cwd, 'tmp'))).to.equal(0);
      });

      it('leaves the cache off when a dir above it is group-writable', () => {
        mkdirSync(join(cacheRoot(), 'spinajs'), { recursive: true, mode: 0o700 });
        chmodSync(join(cacheRoot(), 'spinajs'), 0o775);
        startsAsUsual(start());
        expect(filesIn(join(cacheRoot(), 'spinajs'))).to.equal(0);
        expect(filesIn(join(cwd, 'tmp'))).to.equal(0);
      });
    }
  });

  describe('in an application with no @spinajs/log loaded', () => {
    beforeEach(() => {
      cwd = mkdtempSync(join(tmpdir(), 'spinajs-cli-app-'));
      mkdirSync(join(cwd, 'node_modules', '@spinajs'), { recursive: true });
      symlinkSync(cliPackage, join(cwd, 'node_modules', '@spinajs', 'cli'), 'junction');
      writeFileSync(join(cwd, 'package.json'), '{ "name": "app", "type": "module" }');
    });

    it('prints an unknown command', () => {
      const result = run('no-such-command');
      expect(result.status).to.not.equal(0);
      expect(result.stderr).to.include("unknown command 'no-such-command'");
      noStack(result.stderr);
    });

    it('prints a failed command by its message alone', () => {
      const result = run('manifest:diff', join(cwd, 'no-base.json'), join(cwd, 'no-head.json'));
      expect(result.status).to.not.equal(0);
      expect(result.stderr).to.include('no-base.json');
      noStack(result.stderr);
    });

    it('prints the configuration as JSON on stdout', () => {
      const result = run('configuration:dump', '-p', 'system.cli');
      expect(result.status, result.stderr).to.equal(0);
      expect(JSON.parse(result.stdout)).to.deep.equal({ imports: [] });
    });

    it('prints what upgrade would change', () => {
      mkdirSync(join(cwd, 'src'));
      writeFileSync(join(cwd, 'src', 'a.ts'), "import x from '@spinajs/http/lib/mjs/index.js';\nexport const y = x;\n");
      writeFileSync(join(cwd, 'tsconfig.json'), '{ "compilerOptions": { "module": "node16", "moduleResolution": "node16" }, "include": ["src"] }');

      const result = run('upgrade', '--to', '4', '--dry-run');
      expect(result.status, result.stderr).to.equal(0);
      expect(result.stdout).to.include('would change src/a.ts');
    });

    it('upgrades an app whose compiled configuration does not load in this version', () => {
      mkdirSync(join(cwd, 'lib', 'config'), { recursive: true });
      writeFileSync(join(cwd, 'lib', 'config', 'app.js'), "import { DI } from '@spinajs/di';\nDI.setESMModuleSupport();\nexport default {};\n");
      writeFileSync(join(cwd, 'lib', 'config', 'system.js'), "console.log('app config imported');\nexport default { system: { manifest: { mode: 'require' } } };\n");
      symlinkSync(diPackage, join(cwd, 'node_modules', '@spinajs', 'di'), 'junction');
      writeFileSync(join(cwd, 'index.ts'), "import { DI } from '@spinajs/di';\nDI.setESMModuleSupport();\n");
      writeFileSync(join(cwd, 'tsconfig.json'), '{ "compilerOptions": { "module": "node16", "moduleResolution": "node16" }, "files": ["index.ts"] }');

      const result = run('upgrade', '--to', '4');
      expect(result.status, result.stderr).to.equal(0);
      expect(result.stdout).to.not.include('app config imported');
      expect(readFileSync(join(cwd, 'index.ts'), 'utf8')).to.not.include('setESMModuleSupport');
    });

    it('sends no usage data from upgrade, which cannot read the opt-out in the app config', () => {
      writeFileSync(join(cwd, 'index.ts'), 'export {};\n');
      writeFileSync(join(cwd, 'tsconfig.json'), '{ "files": ["index.ts"] }');
      // The ping runs in the background, and the bin would exit before it says anything.
      writeFileSync(join(cwd, 'late-exit.mjs'), 'const exit = process.exit.bind(process);\nprocess.exit = (code) => void setTimeout(() => exit(code), 2000);\n');
      // A bare environment has none of the variables that switch usage data off; the debug switch prints the event instead of sending it.
      const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, APPDATA: cwd, XDG_CONFIG_HOME: cwd, APP_ENV: 'dev', SPINAJS_USAGE_DEBUG: '1' };

      const result = spawnSync(process.execPath, ['--import', './late-exit.mjs', entry, 'upgrade', '--to', '4'], { cwd, encoding: 'utf8', env });
      expect(result.status, result.stderr).to.equal(0);
      expect(result.stderr).to.not.include('usage data');
      expect(existsSync(join(cwd, 'spinajs', 'usage.json'))).to.equal(false);
    });

    describe('system.cli.imports', () => {
      const configure = (imports: unknown) => {
        mkdirSync(join(cwd, 'lib', 'config'), { recursive: true });
        writeFileSync(join(cwd, 'lib', 'config', 'cli.js'), `export default { system: { cli: { imports: ${JSON.stringify(imports)} } } };`);
      };
      const appModule = (name: string, body: string) => writeFileSync(join(cwd, 'lib', name), body);

      it('imports the listed modules, one after another and relative to the working directory, before the command runs', () => {
        configure(['./lib/db.js', join(cwd, 'lib', 'models.js')]);
        appModule('db.js', "await new Promise((r) => setTimeout(r, 50));\nconsole.log('imported db');");
        appModule('models.js', "console.log('imported models');");

        const result = run('--version');
        expect(result.status, result.stderr).to.equal(0);
        expect(result.stdout).to.match(/^imported db\nimported models\n\d+\.\d+\.\d+/);
      });

      it('takes a file: URL as it is', () => {
        configure([pathToFileURL(join(cwd, 'lib', 'db.js')).href]);
        appModule('db.js', "console.log('imported db');");

        const result = run('--version');
        expect(result.status, result.stderr).to.equal(0);
        expect(result.stdout).to.match(/^imported db\n\d+\.\d+\.\d+/);
      });

      it('runs the Bootstrappers a listed module registers, before the command runs', () => {
        symlinkSync(diPackage, join(cwd, 'node_modules', '@spinajs', 'di'), 'junction');
        configure(['./lib/boot.js']);
        appModule('boot.js', "import { Bootstrapper, DI } from '@spinajs/di';\nclass LateBootstrapper extends Bootstrapper {\n  bootstrap() {\n    console.log('bootstrapped');\n  }\n}\nDI.register(LateBootstrapper).as(Bootstrapper);");

        const result = run('--version');
        expect(result.status, result.stderr).to.equal(0);
        expect(result.stdout).to.match(/^bootstrapped\n\d+\.\d+\.\d+/);
      });

      it('fails naming the entry when a listed module cannot be imported', () => {
        configure(['./lib/db.js']);
        appModule('db.js', "throw new Error('no driver here');");

        const result = run('--version');
        expect(result.status).to.not.equal(0);
        expect(result.stderr).to.include('./lib/db.js');
        expect(result.stderr).to.include('no driver here');
        noStack(result.stderr);
      });

      it('refuses a value that is not a list of paths', () => {
        configure('./lib/db.js');
        appModule('db.js', "console.log('imported db');");

        const result = run('--version');
        expect(result.status).to.not.equal(0);
        expect(result.stderr).to.include('system.cli.imports must be array');
        expect(result.stdout).to.not.include('imported db');
      });
    });
  });

  describe('in an application with a log target', () => {
    beforeEach(() => {
      cwd = mkdtempSync(join(tmpdir(), 'spinajs-cli-log-'));
      mkdirSync(join(cwd, 'node_modules', '@spinajs'), { recursive: true });
      for (const name of ['cli', 'di', 'fs', 'log']) {
        symlinkSync(join(cliPackage, '..', name), join(cwd, 'node_modules', '@spinajs', name), 'junction');
      }
      writeFileSync(join(cwd, 'package.json'), '{ "name": "app", "type": "module" }');
      mkdirSync(join(cwd, 'lib', 'config'), { recursive: true });
    });

    const configure = (target: object, setup: string) => {
      const config = { system: { cli: { imports: ['./lib/setup.js'] } }, logger: { targets: [{ name: 'Target', ...target }], rules: [{ name: '*', level: 'info', target: 'Target' }] } };
      writeFileSync(join(cwd, 'lib', 'config', 'app.js'), `export default ${JSON.stringify(config)};`);
      writeFileSync(join(cwd, 'lib', 'setup.js'), `import { DI } from '@spinajs/di';\nimport { LogTarget } from '@spinajs/log';\nimport { fsService } from '@spinajs/fs';\n${setup}`);
    };
    const fileTarget = { type: 'FileTarget', options: { path: 'logs/app.log' } };

    it('writes the buffered lines before it exits, and keeps the exit code', () => {
      configure(fileTarget, 'await DI.resolve(fsService);\nprocess.exitCode = 2;');

      const result = run('--version');
      expect(result.status, result.stderr).to.equal(2);
      expect(readFileSync(join(cwd, 'logs', 'app.log'), 'utf8')).to.include('Welcome to spinajs cli...');
    });

    it('succeeds when the file cannot be written', () => {
      configure(fileTarget, 'await DI.resolve(fsService);');
      writeFileSync(join(cwd, 'logs'), '');

      const result = run('--version');
      expect(result.status, result.stderr).to.equal(0);
    });

    it('does not wait for a target whose flush never ends', () => {
      // The interval keeps the process alive, as an open connection would.
      configure({ type: 'StuckTarget' }, `DI.register(class StuckTarget extends LogTarget {
  write() {}
  forceFlush() { console.log('flush asked'); return new Promise(() => {}); }
}).as('StuckTarget');
setInterval(() => {}, 1000);`);

      const result = run('--version');
      expect(result.status, result.stderr).to.equal(0);
      expect(result.stdout).to.include('flush asked');
    });
  });
});
