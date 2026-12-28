import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { ClassInfo, DI } from '@spinajs/di';
import { expect } from 'chai';
import 'mocha';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ListFromFiles } from '../src/index.js';

const root = mkdtempSync(join(tmpdir(), 'spinajs-scan-'));
const NAMES = ['app[x]', 'app{a,b}', 'app+(a)'];

class GlobCharactersCfg extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return {
      system: { dirs: { globCharacters: [...NAMES.map((name) => join(root, name)), join(root, NAMES[0], 'sub', 'Sample0.js')] } },
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
    };
  }
}

describe('a scanned directory whose path holds glob syntax', () => {
  before(async () => {
    NAMES.forEach((name, i) => {
      mkdirSync(join(root, name, 'sub'), { recursive: true });
      writeFileSync(join(root, name, 'sub', `Sample${i}.js`), `exports.Sample${i} = class Sample${i} {};`);
    });
    DI.clearCache();
    DI.register(GlobCharactersCfg).as(Configuration);
    await DI.resolve(Configuration);
  });

  after(() => {
    DI.unregister(GlobCharactersCfg);
    DI.clearCache();
    rmSync(root, { recursive: true, force: true });
  });

  it('is scanned as it is named, and a listed file is skipped', async () => {
    const target = { found: undefined as unknown };
    ListFromFiles('/**/*.{ts,js}', 'system.dirs.globCharacters')(target, 'found');

    expect(((await target.found) as ClassInfo<unknown>[]).map((c) => c.name)).to.deep.equal(['Sample0', 'Sample1', 'Sample2']);
  });
});
