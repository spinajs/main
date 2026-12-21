import 'mocha';
import { expect } from 'chai';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isCi, nextSteps, run } from '../src/main.js';
import type { Io } from '../src/main.js';
import type { Runner } from '../src/post.js';
import type { Asker } from '../src/prompts.js';

describe('run', () => {
  let tmp: string;
  let out: string;
  let err: string;
  const io = (over: Partial<Io> = {}): Io => ({
    out: (text) => void (out += text),
    err: (text) => void (err += text),
    interactive: false,
    env: {},
    asker: () => {
      throw new Error('a non-interactive run asked a question');
    },
    runner: () => 0,
    ...over,
  });

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'create-spinajs-main-'));
    out = '';
    err = '';
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it('prints the help', async () => {
    expect(await run(['--help'], io())).to.equal(0);
    expect(out).to.contain('Usage: npm create spinajs@latest');
  });

  it('prints its version', async () => {
    expect(await run(['--version'], io())).to.equal(0);
    expect(out.trim()).to.equal((JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version);
  });

  it('exits 2 and prints the help on a bad flag', async () => {
    expect(await run(['--template', 'web'], io())).to.equal(2);
    expect(err).to.contain('Unknown template "web"');
    expect(err).to.contain('Usage:');
  });

  it('creates the app without asking and prints the next steps', async () => {
    const dir = join(tmp, 'shop');
    expect(await run([dir, '--no-install', '--no-git'], io())).to.equal(0);
    expect(existsSync(join(dir, 'package.json'))).to.equal(true);
    expect(out).to.contain('npm install');
    expect(out).to.contain('npm run build');
  });

  it('installs, then creates the repository', async () => {
    const calls: string[] = [];
    const runner: Runner = (command, args) => {
      calls.push([command, ...args].join(' '));
      return command === 'git' && args[0] === 'rev-parse' ? 128 : 0;
    };
    expect(await run([join(tmp, 'shop'), '--yes'], io({ runner }))).to.equal(0);
    expect(calls[0]).to.equal('npm install');
    expect(calls).to.include('git init -q');
  });

  it('exits 1 and keeps the files when the install fails', async () => {
    const dir = join(tmp, 'shop');
    expect(await run([dir, '--yes', '--no-git'], io({ runner: () => 1 }))).to.equal(1);
    expect(existsSync(join(dir, 'package.json'))).to.equal(true);
    expect(err).to.contain('npm install failed');
  });

  it('asks nothing with --yes in a terminal', async () => {
    expect(await run([join(tmp, 'shop'), '--yes', '--no-install', '--no-git'], io({ interactive: true }))).to.equal(0);
  });

  it('closes the asker when the scaffold refuses the directory', async () => {
    writeFileSync(join(tmp, 'taken.txt'), '');
    let closed = false;
    const asker: Asker = {
      ask: () => Promise.reject(new Error('no question expected')),
      close: () => void (closed = true),
    };
    expect(await run([tmp, '--template', 'api', '--pm', 'npm', '--no-install', '--no-git'], io({ interactive: true, asker: () => asker }))).to.equal(2);
    expect(closed).to.equal(true);
  });

  it('exits 130 with a short note when a question is cancelled', async () => {
    const asker: Asker = {
      ask: () => Promise.reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })),
      close: () => undefined,
    };
    expect(await run([], io({ interactive: true, asker: () => asker }))).to.equal(130);
    expect(err).to.equal('Cancelled.\n');
  });

  it('starts the database before the steps that need it', () => {
    const steps = nextSteps({ directory: 'my-app', template: 'api-orm', db: 'postgres', pm: 'npm', install: true, git: false }, 'my-app', true);
    expect(steps.indexOf('docker compose up -d')).to.be.within(0, steps.indexOf('npm run build'));
  });

  it('quotes a next-steps directory that holds a space', () => {
    expect(nextSteps({ directory: 'my shop', template: 'api', db: 'none', pm: 'npm', install: false, git: false }, 'my shop', false)).to.contain('  cd "my shop"\n');
  });

  it('treats CI=true as non-interactive and CI=false as interactive', () => {
    expect(isCi({ CI: 'true' })).to.equal(true);
    expect(isCi({ CI: '1' })).to.equal(true);
    expect(isCi({ CI: 'false' })).to.equal(false);
    expect(isCi({})).to.equal(false);
  });

  it('creates api-orm from --db alone and full from --template full', async () => {
    for (const db of ['sqlite', 'postgres', 'mysql']) {
      out = '';
      expect(await run([join(tmp, db), '--db', db, '--no-install', '--no-git'], io()), err).to.equal(0);
      expect(out).to.contain('from the api-orm template');
      expect(existsSync(join(tmp, db, 'src/models/Todo.ts')), db).to.equal(true);
    }
    expect(await run([join(tmp, 'full'), '--template', 'full', '--no-install', '--no-git'], io()), err).to.equal(0);
    expect(existsSync(join(tmp, 'full', 'src/schedules/TodosReport.ts'))).to.equal(true);
  });
});
