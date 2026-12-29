import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { join, normalize, resolve } from 'path';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import _ from 'lodash';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { Intl, SpineJsInternationalizationFromJson, guessLanguage } from '../src/index.node.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

export function dir(path: string) {
  return resolve(normalize(join(process.cwd(), 'test', path)));
}

export class ConnectionConf extends FrameworkConfiguration {
  protected onLoad() {
    return {
      logger: {
        targets: [
          {
            name: 'Empty',
            type: 'BlackHoleTarget',
          },
        ],

        rules: [{ name: '*', level: 'trace', target: 'Empty' }],
      },
      system: {
        dirs: {
          locales: [dir('./locales')],
        },
      },
      intl: {
        defaultLocale: 'pl',
      },
    };
  }
}

describe('Internationalization tests', () => {
  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SpineJsInternationalizationFromJson).as(Intl);

  });

  afterEach(async () => {
    DI.clearCache();
  });

  it('Should autoregister in DI', async () => {
    expect(DI.check(Intl)).to.be.true;

    const intl = await DI.resolve(Intl);
    expect(intl.constructor.name).to.eq('SpineJsInternationalizationFromJson');
  });

  it('takes the default language for an empty one', async () => {
    await DI.resolve(Intl);

    expect(guessLanguage('')).to.eq('pl');
  });

  it('Should load multiple json files', async () => {
    const intl = await DI.resolve<Intl>(Intl);

    expect((intl.Locales as any)['en']);
    expect((intl.Locales as any)['pl']);

    expect((intl.Locales as any)['en']).to.deep.include({
      hello: 'hello',
      'hello %s': 'hello %s',
    });

    expect((intl.Locales as any)['pl']).to.deep.include({
      hello: 'witaj',
      world: 'świecie',
      'hello %s': 'witaj %s',
      '%d cats': {
        one: '%d kot',
        two: '%d koty',
        few: '%d koty',
        other: '%d kotów',
      },
    });
  });

  it('should translate simple', async () => {
    const intl = await DI.resolve<Intl>(Intl);

    expect(intl.__('hello %s', 'bemon')).to.eq('witaj bemon');
  });

  it('should translate with specified locale', async () => {
    const intl = await DI.resolve<Intl>(Intl);

    expect(intl.__({ phrase: 'hello %s', locale: 'en' }, 'bemon')).to.eq('hello bemon');
  });

  it('should return original if not exists', async () => {
    const intl = await DI.resolve<Intl>(Intl);

    expect(intl.__('hello from other side')).to.eq('hello from other side');
  });

  it('should translate plural', async () => {
    const intl = await DI.resolve<Intl>(Intl);

    expect(intl.__n('%d cats', 3)).to.eq('3 koty');
    expect(intl.__n('%d cats', 1)).to.eq('1 kot');
    expect(intl.__n('%d cats', 2)).to.eq('2 koty');
    expect(intl.__n('%d cats', 10)).to.eq('10 kotów');
  });

  it('shoudl get avaible translations', async () => {
    const intl = await DI.resolve<Intl>(Intl);
    expect(intl.__l('hello')).to.be.an('array').with.length(3);
  });

  it('should load js files', async () => {
    const intl = await DI.resolve<Intl>(Intl);
    expect((intl.Locales as any)['de']);

    expect((intl.Locales as any)['de']).to.eql({
      hello: 'Backpfeifengesicht',
    });
  });

  it('should pick interval segments of plural forms', async () => {
    const intl = await DI.resolve<Intl>(Intl);
    (intl.Locales as any)['en']['%d files'] = {
      one: '%d file',
      other: '[0] no files|]1,3] a few files|[20,] many files|%d files',
    };
    const n = (count: number) => intl.__n({ phrase: '%d files', locale: 'en' }, count);

    expect(n(0)).to.eq('no files');
    expect(n(1)).to.eq('1 file');
    expect(n(3)).to.eq('a few files');
    expect(n(5)).to.eq('5 files');
    expect(n(25)).to.eq('many files');
  });

  it('should translate plural for region locale and missing phrase', async () => {
    const intl = await DI.resolve<Intl>(Intl);
    (intl.Locales as any)['en-US'] = { '%d files': { one: '%d file', other: '%d files' } };

    expect(intl.__n({ phrase: '%d files', locale: 'en-US' }, 1)).to.eq('1 file');
    expect(intl.__n('%d dogs', 2)).to.eq('2 dogs');
  });

  it('should use the plural forms of the current locale when the requested one has no table', async () => {
    const intl = await DI.resolve<Intl>(Intl);
    const n = (count: number) => intl.__n({ phrase: '%d cats', locale: 'fr' }, count);

    // the rule of fr has no `few`, the one of pl does
    expect(n(1)).to.eq('1 kot');
    expect(n(3)).to.eq('3 koty');
    expect(n(10)).to.eq('10 kotów');
  });

  it('should look a phrase its locale lacks up in the default language', async () => {
    const intl = await DI.resolve<Intl>(Intl);
    // not the current locale: the fallback is intl.defaultLocale
    intl.CurrentLocale = 'de';

    expect(intl.__({ phrase: 'world', locale: 'en' })).to.eq('świecie');
    expect(intl.__('hello %s', 'bemon')).to.eq('witaj bemon');
    expect(intl.__n({ phrase: '%d cats', locale: 'en' }, 3)).to.eq('3 koty');

    expect(intl.__({ phrase: 'hello', locale: 'en' })).to.eq('hello');
    expect(intl.__({ phrase: 'invoice.title', locale: 'en' })).to.eq('invoice.title');
    expect(intl.__n({ phrase: '%d dogs', locale: 'en' }, 2)).to.eq('2 dogs');
  });

  it('should key hashed translations by locale', async () => {
    const intl = await DI.resolve<Intl>(Intl);
    expect(intl.__h('hello')).to.deep.include({ pl: 'witaj' });
  });
});
