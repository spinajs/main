import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { BelongsTo, Connection, HasMany, HasManyToMany, Model, ModelBase, Orm, Primary, QueryContext, Relation, SingleRelation } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';

import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf } from './common.js';

@Connection('sqlite')
@Model('mt_color')
class MtColor extends ModelBase<MtColor> {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('sqlite')
@Model('mt_tag_hint')
class MtTagHint extends ModelBase<MtTagHint> {
  @Primary()
  public Id: number;

  public tag_id: number;

  public hint_id: number;
}

@Connection('sqlite')
@Model('mt_hint')
class MtHint extends ModelBase<MtHint> {
  @Primary()
  public Id: number;

  public Text: string;
}

@Connection('sqlite')
@Model('mt_tag')
class MtTag extends ModelBase<MtTag> {
  @Primary()
  public Id: number;

  public Name: string;

  public color_id: number;

  @BelongsTo(MtColor, 'color_id')
  public Color: SingleRelation<MtColor>;

  @HasManyToMany(MtTagHint, MtHint, { junctionModelSourcePk: 'tag_id', junctionModelTargetPk: 'hint_id' })
  public Hints: Relation<MtHint, MtTag>;
}

@Connection('sqlite')
@Model('mt_post_tag')
class MtPostTag extends ModelBase<MtPostTag> {
  @Primary()
  public Id: number;

  public post_id: number;

  public tag_id: number;
}

@Connection('sqlite')
@Model('mt_post')
class MtPost extends ModelBase<MtPost> {
  @Primary()
  public Id: number;

  public Title: string;

  public blog_id: number;

  @HasManyToMany(MtPostTag, MtTag, { junctionModelSourcePk: 'post_id', junctionModelTargetPk: 'tag_id' })
  public Tags: Relation<MtTag, MtPost>;
}

@Connection('sqlite')
@Model('mt_blog')
class MtBlog extends ModelBase<MtBlog> {
  @Primary()
  public Id: number;

  public main_id: number;

  @BelongsTo(MtPost, 'main_id')
  public Main: SingleRelation<MtPost>;

  @HasMany(MtPost, { foreignKey: 'blog_id' })
  public Posts: Relation<MtPost, MtBlog>;
}

const SCHEMA = [
  'mt_color (Id INTEGER PRIMARY KEY, Name TEXT)',
  'mt_hint (Id INTEGER PRIMARY KEY, Text TEXT)',
  'mt_tag_hint (Id INTEGER PRIMARY KEY, tag_id INTEGER, hint_id INTEGER)',
  'mt_tag (Id INTEGER PRIMARY KEY, Name TEXT, color_id INTEGER)',
  'mt_post_tag (Id INTEGER PRIMARY KEY, post_id INTEGER, tag_id INTEGER)',
  'mt_post (Id INTEGER PRIMARY KEY, Title TEXT, blog_id INTEGER)',
  'mt_blog (Id INTEGER PRIMARY KEY, main_id INTEGER)',
];

// Tag 9 and hint 9 do not exist. Post 2 has only a link to tag 9, post 3 has no link, tag 2 has neither color nor hint.
const ROWS = [
  "mt_color VALUES (1, 'red')",
  "mt_hint VALUES (1, 'why')",
  'mt_tag_hint (tag_id, hint_id) VALUES (1, 1), (1, 9)',
  "mt_tag VALUES (1, 'live', 1), (2, 'plain', NULL)",
  'mt_post_tag (post_id, tag_id) VALUES (1, 9), (1, 1), (1, 2), (2, 9)',
  "mt_post VALUES (1, 'a', 1), (2, 'b', 1), (3, 'c', 1)",
  'mt_blog VALUES (1, 1), (2, 3)',
];

describe('sqlite many-to-many populate with a link whose target is gone', function () {
  this.timeout(25000);

  const tags = (post: MtPost) => post.Tags.map((t) => [t.Id, t.Name]);

  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');

    const orm = await DI.resolve(Orm);
    const connection = orm.Connections.get('sqlite') as SqliteOrmDriver;
    for (const table of SCHEMA) {
      await connection.executeOnDb(`CREATE TABLE ${table}`, [], QueryContext.Schema);
    }
    for (const rows of ROWS) {
      await connection.executeOnDb(`INSERT INTO ${rows}`, [], QueryContext.Insert);
    }
    await orm.reloadTableInfo({ models: [MtColor, MtHint, MtTagHint, MtTag, MtPostTag, MtPost, MtBlog] });
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('loads the members that exist, and an empty list for an owner without one', async () => {
    const posts = await MtPost.query().orderBy('Id').populate('Tags');

    expect(posts.map(tags)).to.deep.equal([
      [
        [1, 'live'],
        [2, 'plain'],
      ],
      [],
      [],
    ]);
    expect(posts.map((p) => p.Tags.Populated)).to.deep.equal([true, true, true]);
  });

  it('gives an owner that can be edited and saved', async () => {
    const post = await MtPost.where('Id', 1).populate('Tags').firstOrFail();
    post.Title = 'edited';
    await post.save();

    expect((await MtPost.where('Id', 1).firstOrFail()).Title).to.eq('edited');
    expect(await MtTag.query().orderBy('Id').select('Id').asRaw()).to.deep.equal([{ Id: 1 }, { Id: 2 }]);
  });

  it('keeps the link without a target on save() and update(), and deletes it on sync()', async () => {
    const links = async () => (await MtPostTag.where('post_id', 1).orderBy('tag_id')).map((l) => l.tag_id);
    const post = await MtPost.where('Id', 1).populate('Tags').firstOrFail();
    post.Title = 'edited';

    await post.save();
    await post.Tags.update();
    expect(await links()).to.deep.equal([1, 2, 9]);

    post.Tags.remove((t) => t.Id === 2);
    await post.save();
    expect(await links()).to.deep.equal([1, 9]);

    await post.Tags.sync();
    expect(await links()).to.deep.equal([1]);
  });

  it('works nested in a belongs-to populate', async () => {
    const blogs = await MtBlog.query()
      .orderBy('Id')
      .populate('Main', function () {
        this.populate('Tags');
      });

    expect(blogs.map((b) => tags(b.Main.Value))).to.deep.equal([
      [
        [1, 'live'],
        [2, 'plain'],
      ],
      [],
    ]);
  });

  it('works three levels deep, from a has-many through two many-to-many relations', async () => {
    const [blog] = await MtBlog.where('Id', 1).populate('Posts', function () {
      this.orderBy('Id').populate('Tags', function () {
        this.where('Name', 'live').populate('Hints').populate('Color');
      });
    });

    expect(blog.Posts.map((p) => p.Tags.map((t) => [t.Name, t.Color.Value?.Name, t.Hints.map((h) => h.Text)]))).to.deep.equal([[['live', 'red', ['why']]], [], []]);
  });
});
