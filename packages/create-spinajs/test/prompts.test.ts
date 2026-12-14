import 'mocha';
import { expect } from 'chai';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { parseCliArgs } from '../src/args.js';
import { UsageError } from '../src/options.js';
import { readlineAsker, resolveOptions } from '../src/prompts.js';
import type { Asker } from '../src/prompts.js';

const scripted = (answers: string[]): Asker & { questions: string[] } => {
  const questions: string[] = [];
  return {
    questions,
    ask: async (question) => {
      questions.push(question);
      return answers.shift() ?? '';
    },
    close: () => undefined,
  };
};

describe('resolveOptions', () => {
  it('asks for everything no flag gave', async () => {
    const asker = scripted(['shop', 'api-orm', 'postgres', 'pnpm', 'n', 'y']);
    expect(await resolveOptions(parseCliArgs([]), asker, {})).to.deep.equal({ directory: 'shop', template: 'api-orm', db: 'postgres', pm: 'pnpm', install: false, git: true });
    expect(asker.questions).to.have.length(6);
  });

  it('does not ask for a database for the api template', async () => {
    const asker = scripted(['shop', 'api', 'npm', 'y', 'y']);
    const options = await resolveOptions(parseCliArgs([]), asker, {});
    expect(options.db).to.equal('none');
    expect(asker.questions).to.have.length(5);
  });

  it('asks only what no flag gave', async () => {
    const asker = scripted(['y']);
    await resolveOptions(parseCliArgs(['shop', '--template', 'api', '--pm', 'npm', '--no-install']), asker, {});
    expect(asker.questions).to.deep.equal(['Create a git repository? (y/n) [y]: ']);
  });

  it('takes an empty answer as the default', async () => {
    const options = await resolveOptions(parseCliArgs([]), scripted([]), { npm_config_user_agent: 'yarn/4.5.0 node/v22.11.0' });
    expect(options).to.deep.equal({ directory: 'spinajs-app', template: 'api', db: 'none', pm: 'yarn', install: true, git: true });
  });

  it('asks again after an answer that is not one of the choices', async () => {
    const asker = scripted(['shop', 'web', 'full', 'sqlite', 'npm', 'y', 'y']);
    expect((await resolveOptions(parseCliArgs([]), asker, {})).template).to.equal('full');
    expect(asker.questions.filter((q) => q.startsWith('Template'))).to.have.length(2);
  });

  it('uses the defaults without an asker', async () => {
    expect(await resolveOptions(parseCliArgs([]), undefined, { npm_config_user_agent: 'pnpm/9.0.0 node/v22.11.0' })).to.deep.equal({ directory: 'spinajs-app', template: 'api', db: 'none', pm: 'pnpm', install: true, git: true });
  });

  it('picks api-orm when only a database is given', async () => {
    expect((await resolveOptions(parseCliArgs(['--db', 'mysql']), undefined, {})).template).to.equal('api-orm');
  });

  it('refuses a bad combination before asking anything', async () => {
    const asker = scripted([]);
    const error = await resolveOptions(parseCliArgs(['--template', 'api', '--db', 'sqlite']), asker, {}).then(() => undefined, (err: unknown) => err);
    expect(error).to.be.instanceOf(UsageError);
    expect(asker.questions).to.be.empty;
  });

  it('offers only the templates that fit a given database', async () => {
    const asker = scripted(['shop', 'api', 'full', 'npm', 'y', 'y']);
    expect((await resolveOptions(parseCliArgs(['--db', 'mysql']), asker, {})).template).to.equal('full');
    expect(asker.questions.filter((q) => q.startsWith('Template'))).to.deep.equal(['Template (api-orm, full) [api-orm]: ', 'Template (api-orm, full) [api-orm]: ']);
  });

  it('does not ask for a template when only one fits the database', async () => {
    const asker = scripted(['shop', 'npm', 'y', 'y']);
    expect((await resolveOptions(parseCliArgs(['--db', 'none']), asker, {})).template).to.equal('api');
    expect(asker.questions.filter((q) => q.startsWith('Template'))).to.be.empty;
  });

  it('asks for another directory when the answer names a non-empty one', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'create-spinajs-prompts-'));
    try {
      writeFileSync(join(tmp, 'taken.txt'), '');
      const asker = scripted([tmp, 'shop']);
      const options = await resolveOptions(parseCliArgs(['--template', 'api', '--pm', 'npm', '--install', '--git']), asker, {});
      expect(options.directory).to.equal('shop');
      expect(asker.questions[1]).to.equal(`${tmp} exists and is not empty. Project directory [spinajs-app]: `);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('readlineAsker', () => {
  it('rejects a pending question with an AbortError when the input ends', async () => {
    const input = new PassThrough();
    const asker = readlineAsker(input, new PassThrough());
    const pending = asker.ask('Template: ');
    input.end();
    const error = await pending.then(() => undefined, (err: unknown) => err);
    expect(error).to.be.instanceOf(Error).with.property('name', 'AbortError');
  });
});
