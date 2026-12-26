import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repositoryProblems } from '../repository-fields.mjs';

const correct = {
  repository: { type: 'git', url: 'git+https://github.com/spinajs/main.git' },
  bugs: { url: 'https://github.com/spinajs/main/issues' },
  homepage: 'https://github.com/spinajs/main#readme',
};

test('accepts the monorepo, with a page of it as homepage', () => {
  assert.deepEqual(repositoryProblems(correct), []);
  assert.deepEqual(repositoryProblems({ ...correct, homepage: 'https://github.com/spinajs/main/tree/master/docs/di#readme' }), []);
});

test('reports each field that is missing or names another repository', () => {
  assert.equal(repositoryProblems({}).length, 3);
  assert.match(repositoryProblems({ ...correct, repository: { type: 'git', url: 'git+https://github.com/spinajs/di.git' } })[0], /^repository\.url is .*spinajs\/di/);
  assert.match(repositoryProblems({ ...correct, bugs: { url: 'https://github.com/spinajs/di/issues' } })[0], /^bugs\.url is /);
  assert.match(repositoryProblems({ ...correct, homepage: 'https://github.com/spinajs/main-old#readme' })[0], /^homepage is /);
});

test('every published workspace package names the monorepo', () => {
  const dir = join(process.cwd(), 'packages');
  const problems = readdirSync(dir)
    .map((name) => join(dir, name, 'package.json'))
    .filter((file) => existsSync(file))
    .map((file) => JSON.parse(readFileSync(file, 'utf8')))
    .filter((p) => p.private !== true)
    .flatMap((p) => repositoryProblems(p).map((problem) => `${p.name}: ${problem}`));
  assert.deepEqual(problems, []);
});
