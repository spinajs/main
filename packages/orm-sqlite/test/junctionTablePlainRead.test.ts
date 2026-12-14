import { DI } from '@spinajs/di';
import { BelongsTo, Connection, HasManyToMany, JunctionTable, Model, ModelBase, Primary, QueryContext, Relation, SingleRelation } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, registerUowConnection } from './uowFixture.js';

@Connection('sqlite')
@Model('jtp_post_tag')
class JtpPostTag extends ModelBase<JtpPostTag> {
  @Primary()
  public Id: number;

  public post_id: number;

  public tag_id: number;

  public Note: string;

  @BelongsTo('JtpPost', 'post_id', 'Id')
  public Post: SingleRelation<JtpPost>;

  @BelongsTo('JtpTag', 'tag_id', 'Id')
  public Tag: SingleRelation<JtpTag>;
}

@Connection('sqlite')
@Model('jtp_shelf_tag')
class JtpShelfTag extends ModelBase<JtpShelfTag> {
  @Primary()
  public Id: number;

  public shelf_id: number;

  public tag_id: number;

  public Place: string;

  @BelongsTo('JtpShelf', 'shelf_id', 'Id')
  public Shelf: SingleRelation<JtpShelf>;

  @BelongsTo('JtpTag', 'tag_id', 'Id')
  public Tag: SingleRelation<JtpTag>;
}

@Connection('sqlite')
@Model('jtp_tag')
class JtpTag extends ModelBase<JtpTag> {
  @Primary()
  public Id: number;

  public Name: string;

  @JunctionTable()
  public Link: JtpPostTag;

  @JunctionTable()
  public Shelved: JtpShelfTag;
}

@Connection('sqlite')
@Model('jtp_shelf')
class JtpShelf extends ModelBase<JtpShelf> {
  @Primary()
  public Id: number;

  @HasManyToMany(JtpShelfTag, JtpTag, { targetModelPKey: 'Id', sourceModelPKey: 'Id', junctionModelTargetPk: 'tag_id', junctionModelSourcePk: 'shelf_id' })
  public Tags: Relation<JtpTag, JtpShelf>;
}

@Connection('sqlite')
@Model('jtp_post')
class JtpPost extends ModelBase<JtpPost> {
  @Primary()
  public Id: number;

  @HasManyToMany(JtpPostTag, JtpTag, { targetModelPKey: 'Id', sourceModelPKey: 'Id', junctionModelTargetPk: 'tag_id', junctionModelSourcePk: 'post_id' })
  public Tags: Relation<JtpTag, JtpPost>;
}

function connection(): SqliteOrmDriver {
  const driver = db().Connections.get('sqlite');
  if (!(driver instanceof SqliteOrmDriver)) {
    throw new Error('the sqlite connection is not booted');
  }
  return driver;
}

describe('sqlite read of a model with a @JunctionTable() property', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await connection().executeOnDb('CREATE TABLE jtp_post (Id INTEGER PRIMARY KEY)', [], QueryContext.Schema);
    await connection().executeOnDb('CREATE TABLE jtp_tag (Id INTEGER PRIMARY KEY, Name TEXT NULL)', [], QueryContext.Schema);
    await connection().executeOnDb('CREATE TABLE jtp_post_tag (Id INTEGER PRIMARY KEY, post_id INTEGER NOT NULL, tag_id INTEGER NOT NULL, Note TEXT NULL)', [], QueryContext.Schema);
    await connection().executeOnDb('INSERT INTO jtp_post VALUES (1)', [], QueryContext.Insert);
    await connection().executeOnDb("INSERT INTO jtp_tag VALUES (1, 'red')", [], QueryContext.Insert);
    await connection().executeOnDb("INSERT INTO jtp_post_tag VALUES (1, 1, 1, 'first')", [], QueryContext.Insert);
    await connection().executeOnDb('CREATE TABLE jtp_shelf (Id INTEGER PRIMARY KEY)', [], QueryContext.Schema);
    await connection().executeOnDb('CREATE TABLE jtp_shelf_tag (Id INTEGER PRIMARY KEY, shelf_id INTEGER NOT NULL, tag_id INTEGER NOT NULL, Place TEXT NULL)', [], QueryContext.Schema);
    await connection().executeOnDb('INSERT INTO jtp_shelf VALUES (1)', [], QueryContext.Insert);
    await connection().executeOnDb("INSERT INTO jtp_shelf_tag VALUES (1, 1, 1, 'top')", [], QueryContext.Insert);
    await db().reloadTableInfo();
  });

  after(() => {
    DI.clearCache();
  });

  it('a plain query leaves the property unset', async () => {
    const tag = await JtpTag.where({ Id: 1 }).first();

    expect(tag?.Name).to.equal('red');
    expect(tag?.Link).to.equal(undefined);
  });

  it('an eager populate fills the property with the junction row the list keeps', async () => {
    const post = await JtpPost.where({ Id: 1 }).populate('Tags').first();
    const [tag] = [...post.Tags];

    expect(tag.Link).to.be.instanceOf(JtpPostTag);
    expect(tag.Link.Note).to.equal('first');
    expect(tag.Link).to.equal(post.Tags.junction<JtpPostTag>(tag));
  });

  it('an eager populate leaves a property typed as another junction model unset', async () => {
    const post = await JtpPost.where({ Id: 1 }).populate('Tags').first();
    const shelf = await JtpShelf.where({ Id: 1 }).populate('Tags').first();
    const [onPost] = [...post.Tags];
    const [onShelf] = [...shelf.Tags];

    expect(onPost.Link.Note).to.equal('first');
    expect(onPost.Shelved).to.equal(undefined);
    expect(onShelf.Shelved.Place).to.equal('top');
    expect(onShelf.Link).to.equal(undefined);
  });

  it('a lazy populate of the relation fills the property with the junction row the list keeps', async () => {
    const post = await JtpPost.where({ Id: 1 }).first();
    await post.Tags.populate();
    const [tag] = [...post.Tags];

    expect(tag.Name).to.equal('red');
    expect(tag.Link).to.be.instanceOf(JtpPostTag);
    expect(tag.Link.Note).to.equal('first');
    expect(tag.Link).to.equal(post.Tags.junction<JtpPostTag>(tag));
  });

  it('a lazy populate leaves a property typed as another junction model unset', async () => {
    const post = await JtpPost.where({ Id: 1 }).first();
    const shelf = await JtpShelf.where({ Id: 1 }).first();
    await post.Tags.populate();
    await shelf.Tags.populate();
    const [onPost] = [...post.Tags];
    const [onShelf] = [...shelf.Tags];

    expect(onPost.Link.Note).to.equal('first');
    expect(onPost.Shelved).to.equal(undefined);
    expect(onShelf.Shelved.Place).to.equal('top');
    expect(onShelf.Link).to.equal(undefined);
  });
});
