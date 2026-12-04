import 'mocha';
import { expect } from 'chai';
import { HELP_TEXT, parseCliArgs } from '../src/args.js';
import { UsageError } from '../src/options.js';

describe('parseCliArgs', () => {
  it('reads the directory and every flag', () => {
    expect(parseCliArgs(['my-app', '--template', 'api-orm', '--db', 'postgres', '--pm', 'pnpm', '--no-install', '--no-git', '--yes'])).to.deep.equal({
      directory: 'my-app',
      template: 'api-orm',
      db: 'postgres',
      pm: 'pnpm',
      install: false,
      git: false,
      yes: true,
      help: false,
      version: false,
    });
  });

  it('reads --flag=value and short flags', () => {
    const args = parseCliArgs(['-t', 'full', '--db=mysql', '-y']);
    expect([args.template, args.db, args.yes]).to.deep.equal(['full', 'mysql', true]);
  });

  it('leaves what no flag gives undefined, so it can be asked', () => {
    expect(parseCliArgs([])).to.deep.equal({
      directory: undefined,
      template: undefined,
      db: undefined,
      pm: undefined,
      install: undefined,
      git: undefined,
      yes: false,
      help: false,
      version: false,
    });
  });

  it('refuses an unknown template', () => {
    expect(() => parseCliArgs(['--template', 'web'])).to.throw(UsageError, 'Unknown template "web". Use one of: api, api-orm, full.');
  });

  it('refuses an unknown option', () => {
    expect(() => parseCliArgs(['--force'])).to.throw(UsageError, "Unknown option '--force'");
  });

  it('refuses a flag and its negation together', () => {
    expect(() => parseCliArgs(['--git', '--no-git'])).to.throw(UsageError, 'Use either --git or --no-git, not both.');
  });

  it('refuses a second directory', () => {
    expect(() => parseCliArgs(['a', 'b'])).to.throw(UsageError, 'Give one project directory, not 2: a b.');
  });

  it('lists every flag in the help text', () => {
    for (const flag of ['--template', '--db', '--pm', '--no-install', '--no-git', '--yes', '--help', '--version']) {
      expect(HELP_TEXT).to.contain(flag);
    }
  });
});
