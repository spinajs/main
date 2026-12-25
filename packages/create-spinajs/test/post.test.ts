import 'mocha';
import { expect } from 'chai';
import { initGit, install, spawnRunner } from '../src/post.js';
import type { Runner } from '../src/post.js';

const recording = (statuses: Record<string, number | null> = {}) => {
  const calls: string[] = [];
  const run: Runner = (command, args) => {
    const line = [command, ...args].join(' ');
    calls.push(line);
    return line in statuses ? statuses[line] : 0;
  };
  return { calls, run };
};

describe('post steps', () => {
  it('installs with the chosen package manager', () => {
    const npm = recording();
    const yarn = recording();
    expect(install('/app', 'pnpm', npm.run)).to.equal(true);
    expect(install('/app', 'yarn', yarn.run)).to.equal(true);
    expect([...npm.calls, ...yarn.calls]).to.deep.equal(['pnpm install', 'yarn']);
  });

  it('reports a failed install', () => {
    expect(install('/app', 'npm', recording({ 'npm install': 1 }).run)).to.equal(false);
  });

  it('creates a repository and commits the files', () => {
    const git = recording({ 'git rev-parse --is-inside-work-tree': 128 });
    expect(initGit('/app', git.run)).to.equal('committed');
    expect(git.calls).to.deep.equal(['git --version', 'git rev-parse --is-inside-work-tree', 'git init -q', 'git add -A', 'git commit -q -m Initial commit from create-spinajs']);
  });

  it('keeps the repository when git has no identity to commit with', () => {
    expect(initGit('/app', recording({ 'git rev-parse --is-inside-work-tree': 128, 'git commit -q -m Initial commit from create-spinajs': 128 }).run)).to.equal('initialized');
  });

  it('tells a failed git init from a skipped one', () => {
    expect(initGit('/app', recording({ 'git rev-parse --is-inside-work-tree': 128, 'git init -q': 128 }).run)).to.equal('failed');
  });

  it('passes the arguments of a command that is not a package manager without a shell', () => {
    const script = 'process.exit(process.argv[1] === "a b & c" ? 0 : 1)';
    expect(spawnRunner(process.execPath, ['-e', script, 'a b & c'], { cwd: process.cwd(), quiet: true })).to.equal(0);
  });

  it('skips git inside another work tree and without git', () => {
    expect(initGit('/app', recording().run)).to.equal('skipped');
    expect(initGit('/app', recording({ 'git --version': null }).run)).to.equal('skipped');
  });
});
