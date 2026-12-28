import 'mocha';
import { expect } from 'chai';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse, resolve } from 'node:path';

import { findBasePath } from '../src/util.js';

describe('findBasePath', () => {
  let root: string;

  before(() => {
    root = mkdtempSync(join(tmpdir(), 'spinajs-base-path-'));
    mkdirSync(join(root, 'node_modules'));
    mkdirSync(join(root, 'apps', 'shop'), { recursive: true });
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  it('answers the nearest directory with a node_modules', () => {
    expect(findBasePath(join(root, 'apps', 'shop'))).to.equal(root);
    expect(findBasePath(root)).to.equal(root);
  });

  it('answers the start when no directory above it has one', () => {
    const start = join(parse(resolve(root)).root, 'spinajs-no-such-folder', 'app');
    expect(findBasePath(start)).to.equal(start);
  });
});
