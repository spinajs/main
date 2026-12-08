import 'mocha';
import { expect } from 'chai';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isCi, run } from '../src/main.js';
import type { Io } from '../src/main.js';
import type { Runner } from '../src/post.js';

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

  it('treats CI=true as non-interactive and CI=false as interactive', () => {
    expect(isCi({ CI: 'true' })).to.equal(true);
    expect(isCi({ CI: '1' })).to.equal(true);
    expect(isCi({ CI: 'false' })).to.equal(false);
    expect(isCi({})).to.equal(false);
  });
});
