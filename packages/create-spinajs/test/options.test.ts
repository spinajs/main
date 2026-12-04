import 'mocha';
import { expect } from 'chai';
import { appName, checkCombination, defaultDatabase, detectPackageManager, oneOf, TEMPLATES, UsageError } from '../src/options.js';

describe('options', () => {
  it('derives an npm package name from the directory', () => {
    expect(appName('/work/my-app')).to.equal('my-app');
    expect(appName('/work/apps/My App/')).to.equal('my-app');
    expect(appName('C:\\work\\Shop_API')).to.equal('shop_api');
    expect(appName('/work/...')).to.equal('spinajs-app');
  });

  it('names the package manager that runs it', () => {
    expect(detectPackageManager('pnpm/9.12.0 npm/? node/v22.11.0 linux x64')).to.equal('pnpm');
    expect(detectPackageManager('yarn/4.5.0 npm/? node/v22.11.0 darwin arm64')).to.equal('yarn');
    expect(detectPackageManager('npm/10.9.0 node/v22.11.0 win32 x64')).to.equal('npm');
    expect(detectPackageManager(undefined)).to.equal('npm');
  });

  it('gives a database to the database templates only', () => {
    expect(defaultDatabase('api')).to.equal('none');
    expect(defaultDatabase('api-orm')).to.equal('sqlite');
    expect(defaultDatabase('full')).to.equal('sqlite');
  });

  it('refuses a database for the api template', () => {
    expect(() => checkCombination('api', 'sqlite')).to.throw(UsageError, '--db sqlite needs a template with a database: use --template api-orm or --template full.');
  });

  it('refuses no database for a database template', () => {
    expect(() => checkCombination('api-orm', 'none')).to.throw(UsageError, '--template api-orm needs a database: use --db sqlite, postgres or mysql.');
  });

  it('names the allowed values of an unknown choice', () => {
    expect(() => oneOf('template', 'web', TEMPLATES)).to.throw(UsageError, 'Unknown template "web". Use one of: api, api-orm, full.');
  });
});
