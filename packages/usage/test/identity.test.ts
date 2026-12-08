import 'mocha';
import { expect } from 'chai';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { nearestPackageName, normalizeRemote, projectId } from '../src/identity.js';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const noGit = () => Promise.resolve(undefined);

describe('usage identity', () => {
  describe('normalizeRemote', () => {
    const table: Array<[string, string | undefined]> = [
      ['git@github.com:spinajs/main.git', 'github.com/spinajs/main'],
      ['https://github.com/spinajs/main.git', 'github.com/spinajs/main'],
      ['https://github.com/spinajs/main', 'github.com/spinajs/main'],
      ['https://user:token@GitHub.com/spinajs/main.git', 'github.com/spinajs/main'],
      ['ssh://git@github.com:22/spinajs/main.git', 'github.com/spinajs/main'],
      ['https://gitlab.example.com/group/sub/app/', 'gitlab.example.com/group/sub/app'],
      ['  git@github.com:spinajs/main.git\n', 'github.com/spinajs/main'],
      ['C:\\repos\\app', undefined],
      ['/srv/git/app.git', undefined],
      ['not a url', undefined],
      ['', undefined],
    ];
    for (const [input, expected] of table) {
      it(`maps ${JSON.stringify(input)} to ${String(expected)}`, () => {
        expect(normalizeRemote(input)).to.equal(expected);
      });
    }
  });

  describe('projectId', () => {
    let tmp: string;
    beforeEach(async () => {
      tmp = await mkdtemp(join(tmpdir(), 'spinajs-usage-id-'));
    });
    afterEach(async () => {
      await rm(tmp, { recursive: true, force: true });
    });

    it('hashes the normalized git remote', async () => {
      const id = await projectId(tmp, () => Promise.resolve('git@github.com:acme/shop.git'));
      expect(id).to.equal(sha('spinajs:remote:github.com/acme/shop'));
    });

    it('gives the ssh and https remotes of one repo the same id', async () => {
      const ssh = await projectId(tmp, () => Promise.resolve('git@github.com:acme/shop.git'));
      const https = await projectId(tmp, () => Promise.resolve('https://github.com/acme/shop'));
      expect(ssh).to.equal(https);
    });

    it('falls back to the nearest package.json name', async () => {
      await writeFile(join(tmp, 'package.json'), JSON.stringify({ name: 'shop-app' }));
      const cwd = join(tmp, 'src', 'deep');
      await mkdir(cwd, { recursive: true });
      expect(await nearestPackageName(cwd)).to.equal('shop-app');
      expect(await projectId(cwd, noGit)).to.equal(sha('spinajs:package:shop-app'));
    });

    it('falls back to the salted path when the nearest package.json has no name', async () => {
      await writeFile(join(tmp, 'package.json'), '{}');
      expect(await projectId(tmp, noGit, 'machine-a')).to.equal(sha(`spinajs:path:machine-a:${tmp}`));
      expect(await projectId(tmp, noGit, 'machine-b')).not.to.equal(await projectId(tmp, noGit, 'machine-a'));
    });

    it('does not salt the remote or the package name', async () => {
      await writeFile(join(tmp, 'package.json'), JSON.stringify({ name: 'shop-app' }));
      expect(await projectId(tmp, noGit, 'machine-a')).to.equal(sha('spinajs:package:shop-app'));
      expect(await projectId(tmp, () => Promise.resolve('git@github.com:acme/shop.git'), 'machine-a')).to.equal(sha('spinajs:remote:github.com/acme/shop'));
    });

    it('ignores a remote that is not a URL', async () => {
      await writeFile(join(tmp, 'package.json'), JSON.stringify({ name: 'local-only' }));
      expect(await projectId(tmp, () => Promise.resolve('C:\\repos\\app'))).to.equal(sha('spinajs:package:local-only'));
    });
  });
});
