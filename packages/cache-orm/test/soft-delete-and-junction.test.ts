import 'mocha';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import { Connection, HasManyToMany, Model, ModelBase, Primary, Relation, SoftDelete } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { Cacheable } from '../src/index.js';
import { bootCacheApp, heard, statements } from './support/app.js';
import type { StatementSpy } from './support/app.js';

@Connection('main')
@Model('label')
@Cacheable()
class Label extends ModelBase<Label> {
  @Primary()
  public Id!: number;

  public Name!: string;
}

@Connection('main')
@Model('article_label')
@Cacheable({ partitionBy: ['article_id'] })
class ArticleLabel extends ModelBase<ArticleLabel> {
  @Primary()
  public Id!: number;

  public article_id!: number;

  public label_id!: number;
}

@Connection('main')
@Model('article')
@Cacheable({ ttl: '1m' })
class Article extends ModelBase<Article> {
  @Primary()
  public Id!: number;

  public Title!: string;

  @SoftDelete()
  public DeletedAt!: DateTime;

  @HasManyToMany(ArticleLabel, Label, { sourceModelPKey: 'Id', targetModelPKey: 'Id', junctionModelSourcePk: 'article_id', junctionModelTargetPk: 'label_id' })
  public Labels!: Relation<Label, Article>;
}

describe('cached reads of a soft-deleted model and of a junction', function () {
  this.timeout(30_000);

  let app: TestApp;
  let sql: StatementSpy;

  beforeEach(async () => {
    app = await bootCacheApp();
    await Article.insert([
      { Id: 1, Title: 'one' },
      { Id: 2, Title: 'two' },
    ]);
    await Label.insert([
      { Id: 1, Name: 'red' },
      { Id: 2, Name: 'blue' },
    ]);
    await ArticleLabel.insert({ article_id: 1, label_id: 1 });
    sql = statements();
  });

  afterEach(async () => {
    sql.restore();
    await app.dispose();
  });

  it('drops the lookup and the lists of a row that destroy() only marks as deleted', async () => {
    const list = () => Article.query().orderBy('Id').cache({ ttl: '1m' });
    await list();
    const article: Article = await Article.get(1);
    await article.destroy();
    const listed: Article[] = await list();

    expect(listed.map((found) => found.Id)).to.deep.eq([2]);
    expect(await Article.get(1)).to.eq(undefined);
    expect(await Article.query().withDeleted()).to.have.length(2);
  });

  it('drops a cached populate through a junction that sync() wrote', async () => {
    const labels = async (): Promise<string[]> => {
      const article: Article = await Article.where('Id', 1).populate('Labels').cache({ ttl: '1m' }).firstOrFail();
      return article.Labels.map((label) => label.Name).sort();
    };
    expect([await labels(), await labels()]).to.deep.eq([['red'], ['red']]);
    expect(sql.selects('article_label')).to.have.length(1);
    const article: Article = await Article.where('Id', 1).populate('Labels').firstOrFail();
    const seen = await heard(app);
    article.Labels.empty();
    article.Labels.push(await Label.where('Id', 2).firstOrFail());
    await article.Labels.sync();

    expect(await labels()).to.deep.eq(['blue']);
    expect(seen.flat()).to.include('any:article_label');
  });
});
