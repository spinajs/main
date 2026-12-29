import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { expect } from 'chai';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Intl, SpineJsInternationalizationFromJson } from '../src/index.node.js';

const root = mkdtempSync(join(tmpdir(), 'spinajs-locales-'));
const NAMES = ['app[x]', 'app{a,b}', 'app+(a)'];

class GlobCharactersConf extends FrameworkConfiguration {
  protected onLoad() {
    return {
      system: { dirs: { locales: [...NAMES.map((name) => join(root, name)), join(root, NAMES[0], 'en.json')] } },
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
      intl: { defaultLocale: 'en' },
    };
  }
}

describe('a locale directory whose path holds glob syntax', () => {
  before(() => {
    for (const name of NAMES) {
      mkdirSync(join(root, name));
      writeFileSync(join(root, name, 'en.json'), JSON.stringify({ [`json ${name}`]: 'yes' }));
      writeFileSync(join(root, name, 'en.cjs'), `module.exports = { 'js ${name}': 'yes' };`);
    }
    DI.clearCache();
    DI.register(GlobCharactersConf).as(Configuration);
    DI.register(SpineJsInternationalizationFromJson).as(Intl);
  });

  after(() => {
    DI.unregister(GlobCharactersConf);
    DI.clearCache();
    rmSync(root, { recursive: true, force: true });
  });

  it('gives its JSON and JS translations, and a listed file is skipped', async () => {
    const intl = await DI.resolve(Intl);

    expect(Object.keys((intl.Locales as Record<string, object>).en)).to.include.members(NAMES.flatMap((name) => [`json ${name}`, `js ${name}`]));
  });
});
