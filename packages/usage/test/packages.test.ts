import 'mocha';
import { expect } from 'chai';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { spinajsPackages } from '../src/packages.js';

async function pkg(dir: string, content: object | undefined) {
  await mkdir(dir, { recursive: true });
  if (content !== undefined) await writeFile(join(dir, 'package.json'), JSON.stringify(content));
}

describe('usage packages', () => {
  let tmp: string;
  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), 'spinajs-usage-pkg-'));
  });
  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  it('lists @spinajs versions from cwd up to the root, nearer first', async () => {
    await pkg(join(tmp, 'app', 'node_modules', '@spinajs', 'orm'), { version: '4.0.3' });
    await pkg(join(tmp, 'app', 'node_modules', '@spinajs', 'broken'), undefined);
    await pkg(join(tmp, 'app', 'node_modules', '@spinajs', 'noversion'), { name: '@spinajs/noversion' });
    await pkg(join(tmp, 'app', 'node_modules', 'lodash'), { version: '4.17.21' });
    await pkg(join(tmp, 'node_modules', '@spinajs', 'orm'), { version: '3.0.0' });
    await pkg(join(tmp, 'node_modules', '@spinajs', 'di'), { version: '4.0.1' });
    const cwd = join(tmp, 'app', 'src');
    await mkdir(cwd, { recursive: true });

    const found = await spinajsPackages(cwd, tmp);

    expect(found).to.deep.equal({ '@spinajs/di': '4.0.1', '@spinajs/orm': '4.0.3' });
    expect(Object.keys(found)).to.deep.equal(['@spinajs/di', '@spinajs/orm']);
  });

  it('answers an empty record when nothing is installed', async () => {
    expect(await spinajsPackages(tmp, tmp)).to.deep.equal({});
  });

  it('skips a corrupt package.json', async () => {
    await mkdir(join(tmp, 'node_modules', '@spinajs', 'bad'), { recursive: true });
    await writeFile(join(tmp, 'node_modules', '@spinajs', 'bad', 'package.json'), '{not json');
    expect(await spinajsPackages(tmp, tmp)).to.deep.equal({});
  });
});
