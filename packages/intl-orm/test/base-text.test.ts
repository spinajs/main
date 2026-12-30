import 'mocha';
import { AsyncLocalStorage } from 'node:async_hooks';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import { use } from 'typescript-mix';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { IIntlAsyncStorage } from '@spinajs/intl';
import { Archived, Connection, HasMany, InsertBehaviour, Migration, Model, ModelBase, OrmDriver, OrmMigration, Primary, Relation } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';

import { TestConfiguration } from './common.js';
import { IntlResource, Translatable, Translate } from '../src/index.js';

@Migration('sqlite')
export class BaseText_2026_12_30_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    for (const name of ['base_article', 'base_part']) {
      await connection.schema().createTable(name, (table) => {
        table.int('Id').primaryKey().notNull();
        table.string('Text', 32);
        table.string('Plain', 32);
        table.int('article_id');
        table.dateTime('ArchivedAt');
      });
    }
    await connection.insert().into('base_article').values({ Id: 1, Text: 'witaj', Plain: 'x' });
    await connection.insert().into('base_part').values({ Id: 1, Text: 'raz', Plain: 'x', article_id: 1 });
    for (const [Resource, Value] of [
      ['BaseArticle', 'hello'],
      ['ArchivedArticle', 'hello'],
      ['MixedArticle', 'hello'],
      ['UnmarkedArticle', 'hello'],
      ['BasePart', 'one'],
    ]) {
      await connection.insert().into('intl_resources').values({ ResourceId: 1, Resource, Column: 'Text', Lang: 'en_GB', Value });
    }
  }

  public async down(): Promise<void> {}
}

@Connection('sqlite')
@Model('base_part')
class BasePart extends Translatable {
  @Primary()
  public Id: number;

  @Translate()
  public Text: string;

  public Plain: string;
}

@Connection('sqlite')
@Model('base_article')
class BaseArticle extends Translatable {
  @Primary()
  public Id: number;

  @Translate()
  public Text: string;

  public Plain: string;

  @HasMany(BasePart, { foreignKey: 'article_id' })
  public Parts: Relation<BasePart, BaseArticle>;
}

@Connection('sqlite')
@Model('base_article')
class ArchivedArticle extends Translatable {
  @Primary()
  public Id: number;

  @Translate()
  public Text: string;

  public Plain: string;

  @Archived()
  public ArchivedAt: DateTime;
}

class AppModel extends ModelBase {
  public ArchiveCalls = 0;

  public async archive() {
    this.ArchiveCalls++;
    return await super.archive();
  }
}

@Connection('sqlite')
@Model('base_article')
class MixedArticle extends AppModel {
  @use(Translatable) this: any;
  declare setLanguage: Translatable['setLanguage'];

  @Primary()
  public Id: number;

  @Translate()
  public Text: string;

  public Plain: string;

  @Archived()
  public ArchivedAt: DateTime;
}

/** Translated by queries, but its rows hold no language. */
@Connection('sqlite')
@Model('base_article')
class UnmarkedArticle extends ModelBase {
  @Primary()
  public Id: number;

  @Translate()
  public Text: string;

  public Plain: string;
}

type Row = ModelBase & { Text: string; Plain: string };

/** What the row and its translations hold in the database. */
async function stored(model: typeof BaseArticle | typeof BasePart | typeof UnmarkedArticle) {
  const row = (await model.where('Id', 1).firstOrFail()) as Row;
  const translations = await IntlResource.where({ Resource: model.name, ResourceId: 1 });
  return { Text: row.Text, Plain: row.Plain, ...Object.fromEntries(translations.map((t) => [t.Lang, t.Value])) };
}

const inRequest = <T>(language: string, fn: () => Promise<T>): Promise<T> => (DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<IIntlAsyncStorage>).run({ language }, fn);

const inEnglish = () => BaseArticle.where('Id', 1).translate('en_GB').firstOrFail();

const withoutText = () => {
  const query = BaseArticle.where('Id', 1).translate('en_GB');
  query.columns(['Id', 'Plain']);
  return query.firstOrFail();
};

describe('the default-language text of a row whose language changes', function () {
  this.timeout(60000);

  before(() => {
    DI.register(TestConfiguration).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });

  beforeEach(async () => {
    await migrateTestDatabase();
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('stays when a row of a translated query is saved in the default language', async () => {
    const article = await inEnglish();
    expect(article.Text).to.eq('hello');
    expect(article.IsDirty).to.eq(false);

    article.setLanguage('pl_PL');
    expect(article.Text).to.eq('witaj');
    await article.update({ Plain: 'y' });

    expect(await stored(BaseArticle)).to.deep.eq({ Text: 'witaj', Plain: 'y', en_GB: 'hello' });
  });

  it('stays when a row loaded in a request in another language is saved in the default language', async () => {
    await inRequest('en_GB', async () => {
      const article = await BaseArticle.getOrFail(1);
      expect(article.Text).to.eq('hello');
      article.setLanguage('pl_PL');
      await article.update({ Plain: 'y' });
    });

    expect(await stored(BaseArticle)).to.deep.eq({ Text: 'witaj', Plain: 'y', en_GB: 'hello' });
  });

  it('is shown again, not the previous language, for a language without translations', async () => {
    const article = await BaseArticle.getOrFail(1);
    await article.translate('en_GB');
    await article.translate('de_DE');
    expect(article.Text).to.eq('witaj');

    await article.update({ Plain: 'y' });

    expect(await stored(BaseArticle)).to.deep.eq({ Text: 'witaj', Plain: 'y', en_GB: 'hello' });
  });

  it('is shown again by translate() to the default language', async () => {
    const article = await inEnglish();
    await article.translate('pl_PL');

    expect(article.Text).to.eq('witaj');
    expect(article.IsDirty).to.eq(false);
  });

  it('stays when the select did not name the translated column', async () => {
    const article = await withoutText();
    article.setLanguage('pl_PL');
    await article.update({ Plain: 'y' });
    expect(await stored(BaseArticle)).to.deep.eq({ Text: 'witaj', Plain: 'y', en_GB: 'hello' });
  });

  it('takes an edit made on a row whose select did not name the translated column', async () => {
    const article = await withoutText();
    article.Text = 'nowy';
    article.setLanguage('pl_PL');
    await article.update();

    expect(await stored(BaseArticle)).to.deep.eq({ Text: 'nowy', Plain: 'x', en_GB: 'hello' });
  });

  it('stays on populated children', async () => {
    const article = await BaseArticle.where('Id', 1).populate('Parts').translate('en_GB').firstOrFail();
    const part = article.Parts[0];
    expect(part.Text).to.eq('one');
    part.setLanguage('pl_PL');
    await part.update({ Plain: 'y' });

    expect(await stored(BasePart)).to.deep.eq({ Text: 'raz', Plain: 'y', en_GB: 'one' });
  });

  it('stays on every row of a saved graph', async () => {
    const article = await BaseArticle.where('Id', 1).populate('Parts').translate('en_GB').firstOrFail();
    for (const row of [article, article.Parts[0]]) {
      row.setLanguage('pl_PL');
      row.Plain = 'y';
    }
    await article.save();

    expect(await stored(BaseArticle)).to.deep.eq({ Text: 'witaj', Plain: 'y', en_GB: 'hello' });
    expect(await stored(BasePart)).to.deep.eq({ Text: 'raz', Plain: 'y', en_GB: 'one' });
  });

  it('is shown again after translations were saved in two languages', async () => {
    const article = await BaseArticle.getOrFail(1);
    article.setLanguage('en_GB');
    await article.update({ Text: 'hi' });
    article.setLanguage('de_DE');
    await article.update({ Text: 'hallo' });
    article.setLanguage('pl_PL');
    expect(article.Text).to.eq('witaj');
    await article.update({ Plain: 'y' });

    expect(await stored(BaseArticle)).to.deep.eq({ Text: 'witaj', Plain: 'y', en_GB: 'hi', de_DE: 'hallo' });
  });

  it('is shown again after a translation was saved in the language of the request', async () => {
    const article = await BaseArticle.getOrFail(1);
    await inRequest('en_GB', () => article.update({ Text: 'hi' }));
    article.setLanguage('pl_PL');

    expect(article.Text).to.eq('witaj');
    expect(await stored(BaseArticle)).to.deep.eq({ Text: 'witaj', Plain: 'x', en_GB: 'hi' });
  });

  it('can be saved as the translation', async () => {
    const article = await inEnglish();
    await article.update({ Text: 'witaj' });

    expect(await stored(BaseArticle)).to.deep.eq({ Text: 'witaj', Plain: 'x', en_GB: 'witaj' });
  });

  it('a text equal to the translation that was loaded is saved in another language', async () => {
    const article = await inEnglish();
    article.setLanguage('de_DE');
    await article.update({ Text: 'hello' });

    expect(await stored(BaseArticle)).to.deep.eq({ Text: 'witaj', Plain: 'x', en_GB: 'hello', de_DE: 'hello' });
  });

  it('a text equal to the translation that was loaded is saved as the default-language text', async () => {
    const article = await inEnglish();
    article.setLanguage('pl_PL');
    await article.update({ Text: 'hello' });

    expect(await stored(BaseArticle)).to.deep.eq({ Text: 'hello', Plain: 'x', en_GB: 'hello' });
  });

  it('an unsaved edit is kept by setLanguage() and saved in the new language', async () => {
    const article = await inEnglish();
    article.Text = 'neu';
    article.setLanguage('de_DE');
    await article.update();

    expect(await stored(BaseArticle)).to.deep.eq({ Text: 'witaj', Plain: 'x', en_GB: 'hello', de_DE: 'neu' });
  });

  it('is the edited one after an update in the default language', async () => {
    const article = await inEnglish();
    article.setLanguage('pl_PL');
    await article.update({ Text: 'czesc' });
    await article.translate('en_GB');
    expect(article.Text).to.eq('hello');
    article.setLanguage('pl_PL');
    expect(article.Text).to.eq('czesc');

    await article.update({ Text: 'witaj' });

    expect(await stored(BaseArticle)).to.deep.eq({ Text: 'witaj', Plain: 'x', en_GB: 'hello' });
  });

  it('is the edited one after an update of a row that holds no language any more', async () => {
    const article = await inEnglish();
    article.setLanguage('');
    await article.update({ Text: 'nowy' });
    article.setLanguage('pl_PL');
    expect(article.Text).to.eq('nowy');

    await article.update({ Text: 'witaj' });

    expect(await stored(BaseArticle)).to.deep.eq({ Text: 'witaj', Plain: 'x', en_GB: 'hello' });
  });

  it('is the inserted one for a new row that holds another language', async () => {
    const article = new BaseArticle({ Id: 2, Text: 'nowy' });
    article.setLanguage('en_GB');
    await article.insert();
    await article.update({ Text: 'new' });
    article.setLanguage('pl_PL');

    expect(article.Text).to.eq('nowy');
    expect((await BaseArticle.getOrFail(2)).Text).to.eq('nowy');
  });

  it('stays, and is not saved as a translation, when the row is read again while it holds another language', async () => {
    const article = await inEnglish();
    article.Plain = 'y';
    await article.save({ reload: true });
    expect(article.Text).to.eq('witaj');
    await article.translate('en_GB');
    expect(article.Text).to.eq('hello');

    await article.refresh();
    expect(article.Text).to.eq('witaj');
    await article.update({ Plain: 'z' });
    article.setLanguage('pl_PL');
    await article.update({ Plain: 'w' });

    expect(await stored(BaseArticle)).to.deep.eq({ Text: 'witaj', Plain: 'w', en_GB: 'hello' });
  });

  for (const [write, load] of [
    ['save()', async () => {
      const article = await inEnglish();
      article.Text = 'hi';
      await article.save();
      return article;
    }],
    ['archive()', async () => {
      const article = await ArchivedArticle.where('Id', 1).translate('en_GB').firstOrFail();
      await article.archive();
      return article;
    }],
    ['insert() over the stored row', async () => {
      const article = await inEnglish();
      await article.insert(InsertBehaviour.InsertOrUpdate);
      return article;
    }],
    ['Model.insert() over the stored row', async () => {
      const article = await inEnglish();
      await BaseArticle.insert(article, InsertBehaviour.InsertOrUpdate);
      return article;
    }],
    ["the archive() of a mixin model's own base", async () => {
      const article = await MixedArticle.where('Id', 1).translate('en_GB').firstOrFail();
      await article.archive();
      expect(article.ArchiveCalls).to.eq(1);
      return article;
    }],
  ] as [string, () => Promise<BaseArticle | ArchivedArticle | MixedArticle>][]) {
    it(`is the text of the table after ${write} in another language, and an edit of it is written`, async () => {
      const article = await load();
      article.setLanguage('pl_PL');
      expect(article.Text).to.eq((await stored(BaseArticle)).Text);

      await article.update({ Text: 'witaj' });

      expect((await stored(BaseArticle)).Text).to.eq('witaj');
    });
  }

  it('stays when a row that holds no language is saved after a translated query', async () => {
    const article = await UnmarkedArticle.where('Id', 1).translate('en_GB').firstOrFail();
    expect(article.Text).to.eq('hello');
    await article.update({ Plain: 'y' });

    expect(await stored(UnmarkedArticle)).to.deep.eq({ Text: 'witaj', Plain: 'y', en_GB: 'hello' });
  });
});
