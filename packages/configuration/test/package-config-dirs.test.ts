import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, normalize } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Bootstrapper, DI, IContainer } from '@spinajs/di';
import { Configuration, CONFIGURATION_SOURCES, ConfigurationSource } from '@spinajs/configuration-common';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';

import { FrameworkConfiguration } from '../src/configuration.js';
import { InvalidConfiguration } from '../src/exception.js';
import { ManifestConfigurationSource } from '../src/manifest-source.js';
import { projectConfigDirs } from '../src/manifest-runtime.js';
import { BaseFileSource, JsFileSource, JsonFileSource } from '../src/sources.js';
import { pendingPackageConfigDirs, registerPackageConfigDir, registeredPackageConfigDirs, type PackageConfigDir } from '../src/package-config-dirs.js';
import { registerConfigurationSchema } from '../src/schemas.js';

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
  let container: IContainer;
  let root: string;
  let app: string;
  let workspaceRoot: string | undefined;

  // Outside the @spinajs scope and outside any node_modules, as a third-party package ships it.
  function vendorPackage(name: string, files: Record<string, unknown>): string {
    const dir = join(root, 'vendor', name, 'lib', 'config');
    for (const [file, content] of Object.entries(files)) write(join(dir, file), content);
    return dir;
  }

  const register = (entry: PackageConfigDir) => registerPackageConfigDir(entry, container);

  const registered = () => registeredPackageConfigDirs(container);

  const pending = () => pendingPackageConfigDirs(container);

  // An ES module package that registers its dir at import, in the container of the test. Returns the URL of its entry.
  async function selfRegisteringPackage(name: string, config: unknown): Promise<string> {
    const registry = new URL('../src/package-config-dirs.ts', import.meta.url).href;
    const lib = join(root, 'vendor', name, 'lib');
    const url = (file: string) => pathToFileURL(join(lib, file)).href;
    write(join(root, 'vendor', name, 'package.json'), { name: `@acme/${name}`, version: '0.0.0', type: 'module' });
    write(join(lib, 'config', `${name}.js`), `export default ${JSON.stringify(config)};`);
    write(join(lib, 'target.js'), 'export const target = { container: undefined };');
    write(
      join(lib, 'index.js'),
      `import { fileURLToPath } from 'node:url';
import { registerPackageConfigDir } from '${registry}';
import { target } from './target.js';
registerPackageConfigDir({ package: '@acme/${name}', dir: fileURLToPath(new URL('./config', import.meta.url)) }, target.container);
`,
    );
    const { target } = (await import(url('target.js'))) as { target: { container?: IContainer } };
    target.container = container;
    return url('index.js');
  }

  async function boot(setup: (c: IContainer) => Promise<void> | void = () => undefined) {
    container.register({ ...process.env, SPINAJS_MANIFEST_MODE: 'off', APP_ENV: 'test' }).asValue('process.env');
    container.register(ManifestConfigurationSource).as(ConfigurationSource);
    container.register(JsFileSource).as(ConfigurationSource);
    container.register(JsonFileSource).as(ConfigurationSource);
    container.register(FrameworkConfiguration).as(Configuration, { replace: true });
    await setup(container);
    return { config: await container.resolve<Configuration>(Configuration) };
  }

  beforeEach(() => {
    container = DI.RootContainer.child({ isolateSingletons: true });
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
    await container.dispose();
    rmSync(root, { recursive: true, force: true });
  });

  it('a registered dir loads into the package layer', async () => {
    const dir = vendorPackage('billing', { 'billing.js': cjs({ billing: { fromPackage: true, currency: 'EUR', methods: ['card'] }, shared: { list: ['billing'] } }) });
    write(join(app, 'lib', 'config', 'app.js'), cjs({ billing: { currency: 'PLN', methods: ['transfer'] } }));
    register({ package: '@acme/billing', dir });

    const { config } = await boot();

    expect(config.get('billing.fromPackage')).to.equal(true);
    expect(config.get('shared.list')).to.deep.equal(['spinajs', 'billing']);
    expect(config.get('billing.currency')).to.equal('PLN');
    expect(config.get('billing.methods')).to.deep.equal(['transfer']);
  });

  it('registered dirs merge after @spinajs dirs, in registration order', async () => {
    const one = vendorPackage('one', { 'one.js': cjs({ shared: { by: 'one', list: ['one'] } }) });
    const two = vendorPackage('two', { 'two.js': cjs({ shared: { by: 'two', list: ['two'] } }) });
    register({ package: '@acme/two', dir: two });
    register({ package: '@acme/one', dir: one });

    const { config } = await boot();

    expect(registered().map((e) => e.package)).to.deep.equal(['@acme/two', '@acme/one']);
    expect(config.get('shared.by')).to.equal('one');
    expect(config.get('shared.list')).to.deep.equal(['spinajs', 'two', 'one']);
  });

  it('no registration leaves CommonDirs unchanged', () => {
    const packageGlob = 'node_modules/@spinajs/*/lib/config';
    const probe = container.resolve(DirsProbe);
    // The constructor detected the app as the hoisting root, so WORKSPACE_ROOT_PATH adds its glob once more.
    expect(process.env.WORKSPACE_ROOT_PATH).to.equal(app);
    const spinajs = [...DirsProbe.ancestors(app).map((d) => normalize(join(d, packageGlob))), normalize(join(app, packageGlob))];

    expect(probe.dirs).to.deep.equal([...spinajs, ...projectConfigDirs(app)]);

    const dir = vendorPackage('billing', {});
    register({ package: '@acme/billing', dir });
    expect(probe.dirs).to.deep.equal([...spinajs, dir, ...projectConfigDirs(app)]);
  });

  it('registering the same package and dir twice is a no-op; another dir throws InvalidOperation', () => {
    const dir = vendorPackage('billing', {});
    register({ package: '@acme/billing', dir });
    register({ package: '@acme/billing', dir });

    expect(registered()).to.deep.equal([{ package: '@acme/billing', dir }]);
    expect(() => register({ package: '@acme/billing', dir: join(root, 'elsewhere') }))
      .to.throw(InvalidOperation, /@acme\/billing/);
    expect(registered()).to.have.length(1);
  });

  it("a dir registered by a config file's import is loaded by the same load", async () => {
    const billing = await selfRegisteringPackage('billing', { billing: { loaded: true }, shared: { list: ['billing'] } });
    write(join(app, 'package.json'), { name: 'app', version: '0.0.0', type: 'module' });
    write(join(app, 'lib', 'config', 'app.js'), `import '${billing}';\nexport default { app: { loaded: true } };`);

    const { config } = await boot();

    expect(registered().map((e) => e.package)).to.deep.equal(['@acme/billing']);
    expect(pending()).to.deep.equal([]);
    expect(config.get('billing.loaded')).to.equal(true);
    expect(config.get('app.loaded')).to.equal(true);
    expect(config.get('shared.list'), 'read once more, not merged twice').to.deep.equal(['spinajs', 'billing']);
  });

  it('a dir registered after the load makes reads throw InvalidOperation naming the package and the fix', async () => {
    const early = vendorPackage('early', { 'early.js': cjs({ early: { loaded: true } }) });
    register({ package: '@acme/early', dir: early });
    const { config } = await boot();

    register({ package: '@acme/late', dir: vendorPackage('late', { 'late.js': cjs({ late: { loaded: true } }) }) });

    const message = /loaded before @acme\/late registered its config dir\. Call "await configuration\.load\(\)" after the last import, or import @acme\/late in the entry before the bootstrappers run/;
    expect(pending()).to.deep.equal(['@acme/late']);
    expect(() => config.get('early.loaded')).to.throw(InvalidOperation, message);
    expect(() => config.get('late.loaded', false)).to.throw(InvalidOperation, message);
    expect(() => config.RootConfig).to.throw(InvalidOperation, message);
    expect(() => config.set('early.loaded', false), 'load() would drop it').to.throw(InvalidOperation, message);
    expect(() => config.merge('early', { loaded: false }), 'load() would drop it').to.throw(InvalidOperation, message);
  });

  it('registering a loaded package again after the load is a no-op', async () => {
    const early = { package: '@acme/early', dir: vendorPackage('early', { 'early.js': cjs({ early: { loaded: true } }) }) };
    register(early);
    const { config } = await boot();

    register(early);

    expect(pending()).to.deep.equal([]);
    expect(config.get('early.loaded')).to.equal(true);
  });

  it('load() after a late registration loads the dir and reads work again', async () => {
    const { config } = await boot();
    register({ package: '@acme/late', dir: vendorPackage('late', { 'late.js': cjs({ late: { loaded: true } }) }) });

    await config.load();

    expect(config.get('late.loaded')).to.equal(true);
    expect(config.get('base.loaded')).to.equal(true);
  });

  it('a package imported after Configuration loaded is noticed without a second bootstrap pass', async () => {
    const billing = await selfRegisteringPackage('billing', { billing: { loaded: true } });
    const { config } = await boot();

    await import(billing);

    expect(pending()).to.deep.equal(['@acme/billing']);
    expect(() => config.get('base.loaded')).to.throw(InvalidOperation, /@acme\/billing/);
    await config.load();
    expect(config.get('billing.loaded')).to.equal(true);
  });

  it('pendingPackageConfigDirs is empty before the load and after a reload', async () => {
    register({ package: '@acme/early', dir: vendorPackage('early', {}) });
    expect(pending()).to.deep.equal([]);

    const { config } = await boot();
    expect(pending()).to.deep.equal([]);

    register({ package: '@acme/one', dir: vendorPackage('one', {}) });
    register({ package: '@acme/two', dir: vendorPackage('two', {}) });
    expect(pending()).to.deep.equal(['@acme/one', '@acme/two']);

    await config.load();
    expect(pending()).to.deep.equal([]);
  });

  it('a registration stays pending when the reload fails', async () => {
    const { config } = await boot();
    const dir = vendorPackage('late', { 'late.json': '{ broken' });
    register({ package: '@acme/late', dir });

    const failure = await config.load().then(() => undefined, (e: unknown) => e);

    expect(failure).to.be.instanceOf(InvalidConfiguration);
    expect(pending()).to.deep.equal(['@acme/late']);
    let stale: unknown;
    try {
      config.get('base.loaded');
    } catch (e) {
      stale = e;
    }
    expect(stale).to.be.instanceOf(InvalidOperation);
    expect((stale as InvalidOperation).message).to.match(/@acme\/late.*The last load\(\) failed/);
    expect((stale as InvalidOperation).cause).to.equal(failure);

    write(join(dir, 'late.json'), { late: { loaded: true } });
    await config.load();
    expect(config.get('late.loaded')).to.equal(true);
  });

  it('a registration while Configuration resolves, after its load, is loaded before the resolve ends', async () => {
    const dir = vendorPackage('billing', { 'billing.js': cjs({ billing: { loaded: true } }) });

    write(join(dir, 'hook.js'), `module.exports = { billingHook: { configure() { this.set('billing.hooked', true); } } };`);
    write(join(app, 'lib', 'config', 'app.js'), `module.exports = { hooked: { list: ['file'], configure() { this.merge('hooked.list', ['hook']); } } };`);

    class RegisteringConfiguration extends FrameworkConfiguration {
      protected override configure(): void {
        super.configure();
        register({ package: '@acme/billing', dir });
      }
    }

    const { config } = await boot((c) => {
      c.register(RegisteringConfiguration).as(Configuration, { replace: true });
    });

    expect(pending()).to.deep.equal([]);
    expect(config.get('billing.loaded')).to.equal(true);
    expect(config.get('billing.hooked'), 'a configure() hook of the late dir').to.equal(true);
    expect(config.get('hooked.list'), 'what a configure() hook merged, once').to.deep.equal(['file', 'hook']);
  });

  it('the load() that reads a late dir runs the configure() hooks, a plain load() does not', async () => {
    write(join(app, 'lib', 'config', 'app.js'), `module.exports = { hooked: { list: ['file'], configure() { this.merge('hooked.list', ['hook']); } } };`);
    const { config } = await boot();
    register({ package: '@acme/late', dir: vendorPackage('late', { 'late.js': `module.exports = { late: { configure() { this.set('late.hooked', true); } } };` }) });

    await config.load();
    expect(config.get('hooked.list')).to.deep.equal(['file', 'hook']);
    expect(config.get('late.hooked')).to.equal(true);

    await config.load();
    expect(config.get('hooked.list')).to.deep.equal(['file']);
  });

  it('a late registration in an isolated child that inherits the Configuration registration is pending there', async () => {
    const { config } = await boot();
    const child = container.child({ isolateSingletons: true });
    const own = await child.resolve<Configuration>(Configuration);
    expect(own).to.not.equal(config);

    registerPackageConfigDir({ package: '@acme/late', dir: vendorPackage('late', { 'late.js': cjs({ late: { loaded: true } }) }) }, child);

    expect(pendingPackageConfigDirs(child)).to.deep.equal(['@acme/late']);
    expect(() => own.get('base.loaded')).to.throw(InvalidOperation, /@acme\/late/);
    expect(config.get('base.loaded'), 'the parent does not read the dir').to.equal(true);

    await own.load();
    expect(own.get('late.loaded')).to.equal(true);
    await child.dispose();
  });

  it('load() of a child Configuration reads a dir registered in the child when the sources are registered in the parent', async () => {
    const { config } = await boot();
    const child = container.child();
    child.register(FrameworkConfiguration).as(Configuration, { replace: true });
    const own = await child.resolve<Configuration>(Configuration);
    expect(own).to.not.equal(config);
    registerPackageConfigDir({ package: '@acme/late', dir: vendorPackage('late', { 'late.js': cjs({ late: { loaded: true } }) }) }, child);

    await own.load();

    expect(pendingPackageConfigDirs(child)).to.deep.equal([]);
    expect(own.get('late.loaded')).to.equal(true);
    await config.load();
    expect(config.get('late.loaded'), 'the parent does not read the dir').to.equal(undefined);
    await child.dispose();
  });

  it('a late registration in the parent is pending in a child Configuration that already loaded', async () => {
    const child = container.child({ isolateSingletons: true });
    child.register(ManifestConfigurationSource).as(ConfigurationSource);
    child.register(JsFileSource).as(ConfigurationSource);
    child.register(FrameworkConfiguration).as(Configuration, { replace: true });
    const own = await child.resolve<Configuration>(Configuration);

    register({ package: '@acme/late', dir: vendorPackage('late', { 'late.js': cjs({ late: { loaded: true } }) }) });

    expect(pendingPackageConfigDirs(child)).to.deep.equal(['@acme/late']);
    expect(() => own.get('base.loaded')).to.throw(InvalidOperation, /@acme\/late/);
    await own.load();
    expect(own.get('late.loaded')).to.equal(true);
    await child.dispose();
  });

  it('a schema registered beside a late dir is checked by the reload, over the defaults of the dir', async () => {
    write(join(app, 'lib', 'config', 'app.js'), cjs({ billing: { currency: 'PLN' } }));
    const { config } = await boot();
    const schema = { $id: 'package-config-dirs-billing', $configurationModule: 'billing', type: 'object', required: ['endpoint'], properties: { currency: { type: 'string' }, endpoint: { type: 'string' } } };

    register({ package: '@acme/billing', dir: vendorPackage('billing', { 'billing.js': cjs({ billing: { currency: 'EUR', endpoint: 'internal' } }) }) });
    expect(() => registerConfigurationSchema(schema, container)).to.not.throw();
    await config.load();

    expect(config.get('billing')).to.deep.equal({ currency: 'PLN', endpoint: 'internal' });
  });

  it('a schema registered beside a late dir still refuses a wrong value, at the reload', async () => {
    const { config } = await boot();
    const schema = { $id: 'package-config-dirs-refused', $configurationModule: 'billing', type: 'object', properties: { retries: { type: 'number' } } };

    register({ package: '@acme/billing', dir: vendorPackage('billing', { 'billing.js': cjs({ billing: { retries: 'many' } }) }) });
    registerConfigurationSchema(schema, container);
    const failure = await config.load().then(() => undefined, (e: unknown) => e);

    expect(failure).to.be.instanceOf(InvalidConfiguration);
    expect((failure as InvalidConfiguration).message).to.contain('billing.retries must be number');
  });

  it('a registration in a child container is not seen by the root Configuration', async () => {
    const { config } = await boot();
    const child = container.child({ isolateSingletons: true });
    registerPackageConfigDir({ package: '@acme/billing', dir: vendorPackage('billing', { 'billing.js': cjs({ billing: { loaded: true } }) }) }, child);

    expect(registeredPackageConfigDirs(child).map((e) => e.package)).to.deep.equal(['@acme/billing']);
    expect(registered()).to.deep.equal([]);
    expect(pending(), 'a load() of this Configuration would never read the dir').to.deep.equal([]);
    await config.load();
    expect(config.get('billing.loaded')).to.equal(undefined);
    await child.dispose();
  });

  it('a child container sees the registrations of its ancestors, each package once', () => {
    const entry = { package: '@acme/billing', dir: vendorPackage('billing', {}) };
    const own = { package: '@acme/own', dir: vendorPackage('own', {}) };
    const child = container.child({ isolateSingletons: true });
    registerPackageConfigDir(entry, child);
    registerPackageConfigDir(own, child);
    register(entry);

    expect(registeredPackageConfigDirs(child)).to.deep.equal([entry, own]);
    expect(() => registerPackageConfigDir({ ...entry, dir: join(root, 'elsewhere') }, child)).to.throw(InvalidOperation, /@acme\/billing/);
  });

  it('clearing the container drops the registrations and clearCache() keeps them; a Bootstrapper makes them again', () => {
    const entry = { package: '@acme/billing', dir: vendorPackage('billing', {}) };

    class BillingConfigBootstrapper extends Bootstrapper {
      public bootstrap(): void {
        register(entry);
      }
    }

    register(entry);
    container.clearCache();
    expect(registered()).to.deep.equal([entry]);

    container.clear();
    expect(registered()).to.deep.equal([]);

    new BillingConfigBootstrapper().bootstrap();
    expect(registered()).to.deep.equal([entry]);
  });

  it('a registration after a failed first load is read by the next load', async () => {
    write(join(app, 'lib', 'config', 'app.json'), '{ broken');
    const failure = await boot().then(() => undefined, (e: unknown) => e);
    expect(failure).to.be.instanceOf(InvalidConfiguration);

    register({ package: '@acme/late', dir: vendorPackage('late', { 'late.js': cjs({ late: { loaded: true } }) }) });
    write(join(app, 'lib', 'config', 'app.json'), { app: { loaded: true } });

    const config = await container.resolve<Configuration>(Configuration);
    expect(config.get('late.loaded')).to.equal(true);
    expect(config.get('app.loaded')).to.equal(true);
  });

  it('a relative dir is refused with InvalidArgument', () => {
    expect(() => register({ package: '@acme/billing', dir: 'lib/config' })).to.throw(InvalidArgument, /@acme\/billing.*lib\/config.*absolute/);
    expect(registered()).to.have.length(0);
  });

  it('a package name in the @spinajs scope is refused with InvalidOperation', () => {
    const dir = vendorPackage('x', {});

    expect(() => register({ package: '@spinajs/x', dir })).to.throw(InvalidOperation, /@spinajs\/x/);
    expect(registered()).to.have.length(0);

    register({ package: '@spinajs-extra/x', dir });
    expect(registered()).to.have.length(1);
  });

  it('a __configuration__ value and a registered dir of one package both load, the dir after the value', async () => {
    container.register({ billing: { currency: 'EUR', fromValue: true } }).asValue(CONFIGURATION_SOURCES.key);
    register({ package: '@acme/billing', dir: vendorPackage('billing', { 'billing.js': cjs({ billing: { currency: 'PLN', fromDir: true } }) }) });

    const { config } = await boot();

    expect(config.get('billing')).to.deep.equal({ currency: 'PLN', fromValue: true, fromDir: true });
  });

  it('a non-existent dir is skipped like any missing dir', async () => {
    register({ package: '@acme/missing', dir: join(root, 'vendor', 'missing', 'lib', 'config') });

    const { config } = await boot();

    expect(config.get('base.loaded')).to.equal(true);
  });

  it('a registered dir has no branch folders', async () => {
    const dir = vendorPackage('billing', { 'branches/tenant/acme/billing.js': cjs({ billing: { inBranchesFolder: true } }) });
    register({ package: '@acme/billing', dir });

    const { config } = await boot();

    expect(config.get('billing.inBranchesFolder')).to.equal(true);
  });

  it('a reload re-reads registered dirs and does not throw', async () => {
    const dir = vendorPackage('billing', { 'billing.json': { billing: { version: 1 } } });
    register({ package: '@acme/billing', dir });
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
        register({ package: '@acme/billing', dir });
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
