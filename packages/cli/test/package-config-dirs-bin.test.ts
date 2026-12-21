import 'mocha';
import { expect } from 'chai';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import { dirname, join, resolve } from 'path';
import { pathToFileURL } from 'url';

/**
 * Programs in child processes, from a directory outside the workspace, with a package outside the `@spinajs` scope that
 * ships config defaults, authz permissions and a command. The fixture imports the packages by file URL because nothing
 * resolves `@spinajs/*` from a temporary directory.
 */
describe('package config dirs under the spinajs bin', function () {
  this.timeout(180000);

  const bin = resolve('lib/cli.js');
  const lib = (pkg: string) => pathToFileURL(fs.realpathSync(resolve('..', pkg, 'lib', 'index.js'))).href;
  const LOADED = 'fixture source loaded';
  let dir: string;

  const write = (file: string, content: string) => {
    fs.mkdirSync(dirname(join(dir, file)), { recursive: true });
    fs.writeFileSync(join(dir, file), content);
  };

  before(() => {
    dir = fs.realpathSync(fs.mkdtempSync(join(os.tmpdir(), 'spinajs-cli-package-dirs-')));
    write('package.json', '{ "type": "module" }');
    write('vendor/package.json', '{ "name": "@acme/vendor", "version": "0.0.0", "type": "module" }');

    write(
      'vendor/lib/config/vendor.js',
      `import { fileURLToPath } from 'node:url';
export default {
  vendor: { greeting: 'hello', currency: 'EUR' },
  authz: { permissions: { 'vendor:read': { list: true } } },
  system: { dirs: { cli: [fileURLToPath(new URL('../cli', import.meta.url))] } },
};
`,
    );

    write(
      'vendor/lib/cli/VendorStatus.js',
      `import { CliCommand, Command } from '${lib('cli')}';
import { AuthzService, SYSTEM } from '${lib('authz')}';
import { Configuration } from '${lib('configuration')}';
import { DI } from '${lib('di')}';
export class VendorStatus extends CliCommand {
  async execute() {
    // can() throws for a permission no configuration declares.
    const authz = await DI.resolve(AuthzService);
    const { greeting, currency } = DI.get(Configuration).get('vendor');
    console.log(\`vendor status: \${greeting} \${currency} \${await authz.can(SYSTEM, 'vendor:read')}\`);
  }
}
Command('vendor:status', 'Prints what the package configured')(VendorStatus);
`,
    );

    const bootstrapper = `import { fileURLToPath } from 'node:url';
import '${lib('authz')}';
import { Bootstrapper, DI } from '${lib('di')}';
import { registerPackageConfigDir } from '${lib('configuration')}';
const VENDOR_CONFIG_DIR = { package: '@acme/vendor', dir: fileURLToPath(new URL('../lib/config', import.meta.url)) };
class VendorConfigBootstrapper extends Bootstrapper {
  bootstrap() { registerPackageConfigDir(VENDOR_CONFIG_DIR); }
}
DI.register(VendorConfigBootstrapper).as(Bootstrapper);
`;
    write('vendor/lib/index.js', `${bootstrapper}registerPackageConfigDir(VENDOR_CONFIG_DIR);\n`);
    write('vendor/lib/bootstrapper-only.js', bootstrapper);

    write(
      'reader.js',
      `import { Bootstrapper, DI } from '${lib('di')}';
import { Configuration } from '${lib('configuration')}';
class ReadingBootstrapper extends Bootstrapper {
  bootstrap() { console.log('second pass reads ' + DI.get(Configuration).get('vendor.greeting')); }
}
DI.register(ReadingBootstrapper).as(Bootstrapper);
`,
    );

    write(
      'reads-at-import.js',
      `import { DI } from '${lib('di')}';
import { Configuration } from '${lib('configuration')}';
console.log('import reads ' + DI.get(Configuration).get('vendor.greeting'));
`,
    );

    // Loaded before the bin: counts the configuration loads.
    write(
      'counter.js',
      `import { DI } from '${lib('di')}';
import { ConfigurationSource } from '${lib('configuration')}';
class CountingSource extends ConfigurationSource {
  get Order() { return 100; }
  async Load() { console.log('${LOADED}'); return {}; }
}
DI.register(CountingSource).as(ConfigurationSource);
`,
    );

    // The bin needs a logger implementation, which an application's config files import as well.
    write(
      'config/app.js',
      `import '${lib('log')}';
if (process.env.FIXTURE_CONFIG_IMPORT) await import(process.env.FIXTURE_CONFIG_IMPORT);
export default { vendor: { currency: 'PLN' }, system: { dirs: { cli: JSON.parse(process.env.FIXTURE_CLI_DIRS ?? '[]') }, cli: { imports: JSON.parse(process.env.FIXTURE_CLI_IMPORTS ?? '[]') } } };
`,
    );

    write('commands/Report.js', `import '../vendor/lib/index.js';\n`);
    write(
      'commands/Other.js',
      `import { CliCommand, Command } from '${lib('cli')}';
import { Configuration } from '${lib('configuration')}';
import { DI } from '${lib('di')}';
export class Other extends CliCommand {
  async execute() {
    const { greeting, currency } = DI.get(Configuration).get('vendor');
    console.log(\`other reads \${greeting} \${currency}\`);
  }
}
Command('other', 'Uses nothing of the package')(Other);
`,
    );

    // Registers only from its bootstrapper, and its config file brings a bootstrapper of its own.
    write('nested/lib/config/nested.js', `import '../../../reader.js';\nexport default { vendor: { greeting: 'nested' } };\n`);
    write(
      'nested/lib/index.js',
      `import { fileURLToPath } from 'node:url';
import { Bootstrapper, DI } from '${lib('di')}';
import { registerPackageConfigDir } from '${lib('configuration')}';
class NestedBootstrapper extends Bootstrapper {
  bootstrap() { registerPackageConfigDir({ package: '@acme/nested', dir: fileURLToPath(new URL('./config', import.meta.url)) }); }
}
DI.register(NestedBootstrapper).as(Bootstrapper);
`,
    );

    write(
      'app.js',
      `import './vendor/lib/index.js';
import { Bootstrapper, DI } from '${lib('di')}';
import { Configuration } from '${lib('configuration')}';
import { AuthzService, SYSTEM } from '${lib('authz')}';
for (const b of DI.resolve(Array.ofType(Bootstrapper))) await b.bootstrap();
const configuration = await DI.resolve(Configuration);
const authz = await DI.resolve(AuthzService);
console.log('app reads ' + configuration.get('vendor.greeting') + ' ' + configuration.get('vendor.currency') + ' ' + await authz.can(SYSTEM, 'vendor:read'));
process.exit(0);
`,
    );
  });

  after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const url = (file: string) => pathToFileURL(join(dir, file)).href;

  function node(args: string[], env: Record<string, string> = {}) {
    const childEnv: NodeJS.ProcessEnv = { ...process.env, ...env };
    delete childEnv.WORKSPACE_ROOT_PATH;
    const result = spawnSync(process.execPath, args, { cwd: dir, env: childEnv, encoding: 'utf-8', timeout: 150000 });
    return { status: result.status, output: `${result.stdout}\n${result.stderr}`, lines: result.stdout.split(/\r?\n/) };
  }

  const spinajs = (args: string[], env: Record<string, string>, preload: string[] = ['counter.js']) => node([...preload.flatMap((file) => ['--import', url(file)]), bin, ...args], env);

  const loads = (lines: string[]) => lines.filter((l) => l === LOADED).length;

  const imports = (...files: string[]) => ({ FIXTURE_CLI_IMPORTS: JSON.stringify(files) });

  it('a package imported by a config file has its registered dir loaded', () => {
    const { status, output, lines } = spinajs(['vendor:status'], { FIXTURE_CONFIG_IMPORT: url('vendor/lib/index.js') });

    expect(status, output).to.equal(0);
    expect(lines).to.include('vendor status: hello PLN true');
  });

  it('a package listed in system.cli.imports has its registered dir loaded before the second bootstrapper pass', () => {
    const { status, output, lines } = spinajs(['vendor:status'], imports('./vendor/lib/index.js', './reader.js'));

    expect(status, output).to.equal(0);
    expect(lines).to.include('second pass reads hello');
    expect(loads(lines), 'one reload').to.equal(2);
  });

  it('a module of system.cli.imports reads the configuration at import after an earlier one registered its dir', () => {
    const { status, output, lines } = spinajs(['vendor:status'], imports('./vendor/lib/index.js', './reads-at-import.js'));

    expect(status, output).to.equal(0);
    expect(lines).to.include('import reads hello');
    expect(lines).to.include('vendor status: hello PLN true');
    expect(loads(lines), 'one reload').to.equal(2);
  });

  it('a package that registers only from its Bootstrapper has its dir loaded after the second pass', () => {
    const { status, output, lines } = spinajs(['vendor:status'], imports('./vendor/lib/bootstrapper-only.js'));

    expect(status, output).to.equal(0);
    expect(lines).to.include('vendor status: hello PLN true');
    expect(loads(lines), 'one reload').to.equal(2);
  });

  it('a package that only a command file imports has its dir loaded before the command runs', () => {
    const { status, output, lines } = spinajs(['other'], { FIXTURE_CLI_DIRS: JSON.stringify([join(dir, 'commands')]) });

    expect(status, output).to.equal(0);
    expect(lines).to.include('other reads hello PLN');
    expect(loads(lines), 'one reload').to.equal(2);
  });

  it('a bootstrapper that a config file of the last reload registers runs', () => {
    const { status, output, lines } = spinajs(['--version'], imports('./nested/lib/index.js'));

    expect(status, output).to.equal(0);
    expect(lines).to.include('second pass reads nested');
    expect(loads(lines), 'one reload').to.equal(2);
  });

  it('a bootstrapper of the second pass reads a value of the registered dir', () => {
    const { status, output, lines } = spinajs(['--version'], { FIXTURE_CONFIG_IMPORT: url('vendor/lib/index.js'), ...imports('./reader.js') });

    expect(status, output).to.equal(0);
    expect(lines).to.include('second pass reads hello');
  });

  it("system.dirs.cli of a registered dir adds the package's commands", () => {
    const { status, output, lines } = spinajs(['vendor:status'], imports('./vendor/lib/index.js'));

    expect(status, output).to.equal(0);
    expect(lines).to.include('vendor status: hello PLN true');
  });

  it('the bin loads the configuration once when nothing registers late', () => {
    const { status, output, lines } = spinajs(['--version'], {});

    expect(status, output).to.equal(0);
    expect(loads(lines)).to.equal(1);
  });

  it('node --import registers before the first pass and needs no reload', () => {
    const { status, output, lines } = spinajs(['vendor:status'], {}, ['counter.js', 'vendor/lib/index.js']);

    expect(status, output).to.equal(0);
    expect(lines).to.include('vendor status: hello PLN true');
    expect(loads(lines)).to.equal(1);
  });

  it('the same package works in an application entry that imports it before the bootstrappers run', () => {
    const { status, output, lines } = node(['app.js']);

    expect(status, output).to.equal(0);
    expect(lines).to.include('app reads hello PLN true');
  });
});
