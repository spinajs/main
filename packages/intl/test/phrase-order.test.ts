import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { expect } from 'chai';
import { join } from 'path';
import { Intl, TranslationSource } from '../src/index.node.js';

const dir = (path: string) => join(process.cwd(), 'test', path);

class PackageThenAppConf extends FrameworkConfiguration {
  protected onLoad() {
    return {
      logger: {
        targets: [{ name: 'Empty', type: 'BlackHoleTarget' }],
        rules: [{ name: '*', level: 'trace', target: 'Empty' }],
      },
      system: { dirs: { locales: [dir('locales'), dir('locales-app')] } },
      intl: { defaultLocale: 'pl' },
    };
  }
}

class EditorPhrases extends TranslationSource {
  public async load() {
    return { pl: { world: 'ziemia' } };
  }
}

describe('Phrase defined more than once', () => {
  beforeEach(() => {
    DI.register(PackageThenAppConf).as(Configuration);
  });

  afterEach(() => {
    DI.unregister(EditorPhrases);
    DI.clearCache();
  });

  it('takes the JSON file of the later directory', async () => {
    const intl = await DI.resolve(Intl);

    expect(intl.__('hello')).to.eq('cześć');
    expect(intl.__('hello %s', 'Anna')).to.eq('witaj Anna');
  });

  it('merges plural forms, the later directory replaces its own forms only', async () => {
    const intl = await DI.resolve(Intl);

    expect(intl.__n('%d cats', 3)).to.eq('3 kotki');
    expect(intl.__n('%d cats', 1)).to.eq('1 kot');
  });

  it('takes the JS file of the later directory', async () => {
    const intl = await DI.resolve(Intl);

    expect(intl.__({ phrase: 'hello', locale: 'de' })).to.eq('Hallo');
  });

  it('takes the source registered last', async () => {
    DI.register(EditorPhrases).as(TranslationSource);
    const intl = await DI.resolve(Intl);

    expect(intl.__('world')).to.eq('ziemia');
    expect(intl.__('hello')).to.eq('cześć');
  });
});
