import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, normalize } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Bootstrapper, DI, IContainer } from '@spinajs/di';
import { Configuration, ConfigurationSource } from '@spinajs/configuration-common';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';

import { FrameworkConfiguration } from '../src/configuration.js';
import { InvalidConfiguration } from '../src/exception.js';
import { ManifestConfigurationSource } from '../src/manifest-source.js';
import { projectConfigDirs } from '../src/manifest-runtime.js';
import { BaseFileSource, JsFileSource, JsonFileSource } from '../src/sources.js';
import { registerPackageConfigDir, registeredPackageConfigDirs, resetPackageConfigDirs } from '../src/package-config-dirs.js';

const write = (file: string, content: unknown) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
};

const cjs = (value: unknown) => `module.exports = ${JSON.stringify(value)};`;

class DirsProbe extends JsFileSource {
  public get dirs(): string[] {
    return this.CommonDirs;
  }

  public static ancestors(dir: string): string[] {
    return BaseFileSource.nodeModulesAncestors(dir);
  }
}

describe('registered package config dirs', () => {
  const open: IContainer[] = [];
  let root: string;
  let app: string;
  let workspaceRoot: string | undefined;

  // Outside the @spinajs scope and outside any node_modules, as a third-party package ships it.
  function vendorPackage(name: string, files: Record<string, unknown>): string {
    const dir = join(root, 'vendor', name, 'lib', 'config');
    for (const [file, content] of Object.entries(files)) write(join(dir, file), content);
    return dir;
  }

  async function boot(setup: (c: IContainer) => Promise<void> | void = () => undefined) {
    const container = DI.RootContainer.child({ isolateSingletons: true });
    open.push(container);
    container.register({ ...process.env, SPINAJS_MANIFEST_MODE: 'off', APP_ENV: 'test' }).asValue('process.env');
    container.register(ManifestConfigurationSource).as(ConfigurationSource);
    container.register(JsFileSource).as(ConfigurationSource);
    container.register(JsonFileSource).as(ConfigurationSource);
    container.register(FrameworkConfiguration).as(Configuration, { replace: true });
    await setup(container);
    return { container, config: await container.resolve<Configuration>(Configuration) };
  }

  beforeEach(() => {
    resetPackageConfigDirs();
    workspaceRoot = process.env.WORKSPACE_ROOT_PATH;
    delete process.env.WORKSPACE_ROOT_PATH;
    root = realpathSync(mkdtempSync(join(tmpdir(), 'spinajs-package-dirs-')));
    app = join(root, 'app');
    write(join(app, 'package.json'), { name: 'app', version: '0.0.0' });
    const base = join(app, 'node_modules', '@spinajs', 'base');
    write(join(base, 'package.json'), { name: '@spinajs/base', version: '0.0.0' });
    write(join(base, 'lib', 'config', 'base.js'), cjs({ base: { loaded: true }, shared: { by: 'spinajs', list: ['spinajs'] } }));
    sinon.stub(process, 'cwd').returns(app);
  });

  afterEach(async () => {
    sinon.restore();
    if (workspaceRoot === undefined) delete process.env.WORKSPACE_ROOT_PATH;
    else process.env.WORKSPACE_ROOT_PATH = workspaceRoot;
    for (const c of open.splice(0).reverse()) await c.dispose();
    rmSync(root, { recursive: true, force: true });
    resetPackageConfigDirs();
  });

  it('a registered dir loads into the package layer', async () => {
    const dir = vendorPackage('billing', { 'billing.js': cjs({ billing: { fromPackage: true, currency: 'EUR', methods: ['card'] }, shared: { list: ['billing'] } }) });
    write(join(app, 'lib', 'config', 'app.js'), cjs({ billing: { currency: 'PLN', methods: ['transfer'] } }));
    registerPackageConfigDir({ package: '@acme/billing', dir });

    const { config } = await boot();

    expect(config.get('billing.fromPackage')).to.equal(true);
    expect(config.get('shared.list')).to.deep.equal(['spinajs', 'billing']);
    expect(config.get('billing.currency')).to.equal('PLN');
    expect(config.get('billing.methods')).to.deep.equal(['transfer']);
  });

  it('registered dirs merge after @spinajs dirs, in registration order', async () => {
    const one = vendorPackage('one', { 'one.js': cjs({ shared: { by: 'one', list: ['one'] } }) });
    const two = vendorPackage('two', { 'two.js': cjs({ shared: { by: 'two', list: ['two'] } }) });
    registerPackageConfigDir({ package: '@acme/two', dir: two });
    registerPackageConfigDir({ package: '@acme/one', dir: one });

    const { config } = await boot();

    expect(registeredPackageConfigDirs().map((e) => e.package)).to.deep.equal(['@acme/two', '@acme/one']);
    expect(config.get('shared.by')).to.equal('one');
    expect(config.get('shared.list')).to.deep.equal(['spinajs', 'two', 'one']);
  });

  it('no registration leaves CommonDirs unchanged', () => {
    const packageGlob = 'node_modules/@spinajs/*/lib/config';
    const probe = new DirsProbe();
    // The constructor detected the app as the hoisting root, so WORKSPACE_ROOT_PATH adds its glob once more.
    expect(process.env.WORKSPACE_ROOT_PATH).to.equal(app);
    const spinajs = [...DirsProbe.ancestors(app).map((d) => normalize(join(d, packageGlob))), normalize(join(app, packageGlob))];

    expect(probe.dirs).to.deep.equal([...spinajs, ...projectConfigDirs(app)]);

    const dir = vendorPackage('billing', {});
    registerPackageConfigDir({ package: '@acme/billing', dir });
    expect(new DirsProbe().dirs).to.deep.equal([...spinajs, dir, ...projectConfigDirs(app)]);
  });

  it('registering the same package and dir twice is a no-op; another dir throws InvalidOperation', () => {
    const dir = vendorPackage('billing', {});
    registerPackageConfigDir({ package: '@acme/billing', dir });
    registerPackageConfigDir({ package: '@acme/billing', dir });

    expect(registeredPackageConfigDirs()).to.deep.equal([{ package: '@acme/billing', dir }]);
    expect(() => registerPackageConfigDir({ package: '@acme/billing', dir: join(root, 'elsewhere') }))
      .to.throw(InvalidOperation, /@acme\/billing/);
    expect(registeredPackageConfigDirs()).to.have.length(1);
  });

  it('registering after Configuration loaded throws InvalidOperation naming the package and the fix', async () => {
    const early = vendorPackage('early', { 'early.js': cjs({ early: { loaded: true } }) });
    registerPackageConfigDir({ package: '@acme/early', dir: early });
    await boot();

    const late = vendorPackage('late', { 'late.js': cjs({ late: { loaded: true } }) });
    expect(() => registerPackageConfigDir({ package: '@acme/late', dir: late }))
      .to.throw(InvalidOperation, /@acme\/late.*import @acme\/late in the app's entry before the bootstrappers run/);
    expect(registeredPackageConfigDirs().map((e) => e.package)).to.deep.equal(['@acme/early']);

    // A second bootstrap pass registers what it registered before: nothing would go missing.
    expect(() => registerPackageConfigDir({ package: '@acme/early', dir: early })).to.not.throw();
  });

  it('registering from inside the load fails the load with the error', async () => {
    // The same module instance the configuration reads its registry from: the test runs on the sources.
    const registry = new URL('../src/package-config-dirs.ts', import.meta.url).href;
    const pkg = join(root, 'vendor', 'billing');
    write(join(pkg, 'package.json'), { name: '@acme/billing', version: '0.0.0', type: 'module' });
    write(join(pkg, 'lib', 'config', 'billing.js'), 'export default { billing: { loaded: true } };');
    write(
      join(pkg, 'lib', 'index.js'),
      `import { fileURLToPath } from 'node:url';\nimport { registerPackageConfigDir } from '${registry}';\nregisterPackageConfigDir({ package: '@acme/billing', dir: fileURLToPath(new URL('./config', import.meta.url)) });\n`,
    );
    write(join(app, 'package.json'), { name: 'app', version: '0.0.0', type: 'module' });
    write(join(app, 'lib', 'config', 'app.js'), `import '${pathToFileURL(join(pkg, 'lib', 'index.js')).href}';\nexport default { app: { loaded: true } };`);

    let error: unknown;
    try {
      await boot();
    } catch (e) {
      error = e;
    }

    expect(error).to.be.instanceOf(InvalidConfiguration);
    expect((error as InvalidConfiguration).message).to.match(/@acme\/billing .* while the configuration loads/);
    expect((error as InvalidConfiguration).cause).to.be.instanceOf(InvalidOperation);
    expect(registeredPackageConfigDirs()).to.have.length(0);
  });

  it('a relative dir is refused with InvalidArgument', () => {
    expect(() => registerPackageConfigDir({ package: '@acme/billing', dir: 'lib/config' })).to.throw(InvalidArgument, /@acme\/billing.*lib\/config.*absolute/);
    expect(registeredPackageConfigDirs()).to.have.length(0);
  });

  it('a non-existent dir is skipped like any missing dir', async () => {
    registerPackageConfigDir({ package: '@acme/missing', dir: join(root, 'vendor', 'missing', 'lib', 'config') });

    const { config } = await boot();

    expect(config.get('base.loaded')).to.equal(true);
  });

  it('a registered dir has no branch folders', async () => {
    const dir = vendorPackage('billing', { 'branches/tenant/acme/billing.js': cjs({ billing: { inBranchesFolder: true } }) });
    registerPackageConfigDir({ package: '@acme/billing', dir });

    const { config } = await boot();

    expect(config.get('billing.inBranchesFolder')).to.equal(true);
  });

  it('a reload re-reads registered dirs and does not throw', async () => {
    const dir = vendorPackage('billing', { 'billing.json': { billing: { version: 1 } } });
    registerPackageConfigDir({ package: '@acme/billing', dir });
    const { config } = await boot();
    expect(config.get('billing.version')).to.equal(1);

    write(join(dir, 'billing.json'), { billing: { version: 2 } });
    await config.load();

    expect(config.get('billing.version')).to.equal(2);
  });

  it('a bootstrapper registering a dir before DI.resolve(Configuration) gets its config loaded', async () => {
    const dir = vendorPackage('billing', { 'billing.js': cjs({ billing: { fromBootstrapper: true } }) });

    class BillingConfigBootstrapper extends Bootstrapper {
      public bootstrap(): void {
        registerPackageConfigDir({ package: '@acme/billing', dir });
      }
    }

    const { config } = await boot(async (container) => {
      container.register(BillingConfigBootstrapper).as(Bootstrapper);
      // The entry point's first pass, before the Configuration resolves.
      for (const bootstrapper of container.resolve(Array.ofType(Bootstrapper))) await bootstrapper.bootstrap();
    });

    expect(config.get('billing.fromBootstrapper')).to.equal(true);
  });
});
