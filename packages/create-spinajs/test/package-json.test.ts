import 'mocha';
import { expect } from 'chai';
import { appPackageJson } from '../src/package-json.js';
import type { CreateOptions } from '../src/options.js';

const options = (over: Partial<CreateOptions> = {}): CreateOptions => ({ directory: 'my-app', template: 'api', db: 'none', pm: 'npm', install: false, git: false, ...over });

describe('appPackageJson', () => {
  it('pins every @spinajs package to the creator version', () => {
    const pkg = appPackageJson(options(), '4.0.0', 'my-app');
    const pins = Object.entries({ ...pkg.dependencies, ...pkg.devDependencies }).filter(([name]) => name.startsWith('@spinajs/'));
    expect(pins).to.not.be.empty;
    for (const [, version] of pins) expect(version).to.equal('4.0.0');
  });

  it('lists the packages of the api template', () => {
    const pkg = appPackageJson(options(), '4.0.0', 'my-app');
    expect(Object.keys(pkg.dependencies)).to.deep.equal(['@spinajs/configuration', '@spinajs/di', '@spinajs/fs', '@spinajs/http', '@spinajs/log']);
    expect(Object.keys(pkg.devDependencies)).to.deep.equal(['@spinajs/cli', '@spinajs/compiler', '@spinajs/testing', '@types/mocha', '@types/node', 'mocha', 'typescript']);
  });

  it('writes the build, doctor and test scripts', () => {
    const { scripts } = appPackageJson(options(), '4.0.0', 'my-app');
    expect(scripts.build).to.equal('tsc -p tsconfig.json && spinajs build --fail-on-warning');
    expect(scripts.doctor).to.equal('spinajs doctor --fail-on warning');
    expect(scripts.test).to.equal('tsc -p tsconfig.json && spinajs build --fail-on-warning && tsc -p tsconfig.test.json && mocha "lib-test/**/*.test.js"');
    expect(scripts.start).to.equal('node lib/index.js');
  });

  it('is a private ESM package with the framework Node floor', () => {
    const pkg = appPackageJson(options(), '4.0.0', 'shop');
    expect([pkg.name, pkg.private, pkg.type, pkg.engines.node]).to.deep.equal(['shop', true, 'module', '>=24.11.0']);
  });

  it('adds the orm, its cli and the driver, and keeps the cli for production', () => {
    const pkg = appPackageJson(options({ template: 'api-orm', db: 'sqlite' }), '4.0.0', 'my-app');
    expect(Object.keys(pkg.dependencies)).to.deep.equal(['@spinajs/cli', '@spinajs/configuration', '@spinajs/di', '@spinajs/fs', '@spinajs/http', '@spinajs/log', '@spinajs/orm', '@spinajs/orm-cli', '@spinajs/orm-sqlite']);
    expect(pkg.devDependencies).to.not.have.property('@spinajs/cli');
    expect(pkg.scripts.migrate).to.equal('spinajs migrate-up');
    expect(pkg.scripts['migrate:create']).to.equal('spinajs migrate-create --dir ./src/migrations --name');
  });

  it('installs the driver of the chosen database', () => {
    expect(appPackageJson(options({ template: 'api-orm', db: 'postgres' }), '4.0.0', 'x').dependencies).to.have.property('@spinajs/orm-postgres', '4.0.0');
    expect(appPackageJson(options({ template: 'api-orm', db: 'mysql' }), '4.0.0', 'x').dependencies).to.have.property('@spinajs/orm-mysql', '4.0.0');
  });

  it('adds the sign-in, access and scheduler packages for full', () => {
    const deps = Object.keys(appPackageJson(options({ template: 'full', db: 'sqlite' }), '4.0.0', 'x').dependencies);
    expect(deps).to.include.members(['@spinajs/authn-http', '@spinajs/authz-rbac', '@spinajs/session-provider-db', '@spinajs/users', '@spinajs/scheduler', '@spinajs/util']);
  });
});
