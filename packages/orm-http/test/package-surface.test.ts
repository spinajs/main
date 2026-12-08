import 'mocha';
import { expect } from 'chai';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as api from '../src/index.js';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const RELATIVE_SPECIFIER = /(?:\bfrom|\bimport)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g;

function sourceModules(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return sourceModules(path);
    }
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') ? [path] : [];
  });
}

function reachableFrom(entry: string): Set<string> {
  const seen = new Set<string>();
  const pending = [entry];
  while (pending.length > 0) {
    const file = pending.pop()!;
    if (seen.has(file)) {
      continue;
    }
    seen.add(file);
    for (const [, specifier] of readFileSync(file, 'utf8').matchAll(RELATIVE_SPECIFIER)) {
      const target = resolve(dirname(file), specifier.replace(/\.js$/, '.ts'));
      if (existsSync(target)) {
        pending.push(target);
      }
    }
  }
  return seen;
}

describe('@spinajs/orm-http package surface', () => {
  it('has no source module that the package entry cannot reach', () => {
    const reachable = reachableFrom(join(SRC, 'index.ts'));
    const unreachable = sourceModules(SRC)
      .filter((file) => !reachable.has(file))
      .map((file) => relative(SRC, file).replace(/\\/g, '/'));

    expect(unreachable).to.deep.equal([]);
  });

  it('keeps JsonApiIncomingObject exported and exports no RepositoryMiddleware', () => {
    expect(api.JsonApiIncomingObject).to.be.a('function');
    expect(Object.keys(api)).to.not.include('RepositoryMiddleware');
  });
});
