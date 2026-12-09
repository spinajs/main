import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Archived, BelongsTo, Connection, HasMany, HasManyToMany, Model, ModelBase, Orm, Primary, QueryContext, Recursive, Relation, SingleRelation, SoftDelete } from '@spinajs/orm';
import { DateTime } from 'luxon';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';

import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf } from './common.js';

@Connection('sqlite')
@Model('ep_tag')
class EpTag extends ModelBase<EpTag> {
  @Primary()
  public Id: number;

  public Name: string;

  @Archived()
  public ArchivedAt: DateTime;
}

@Connection('sqlite')
@Model('ep_kid_tag')
class EpKidTag extends ModelBase<EpKidTag> {
  @Primary()
  public Id: number;

  public kid_id: number;

  public tag_id: number;

  @SoftDelete()
  public DeletedAt: DateTime;

  @Archived()
  public ArchivedAt: DateTime;

  @BelongsTo(EpTag, 'tag_id', 'Id')
  public Tag: SingleRelation<EpTag>;
}

@Connection('sqlite')
@Model('ep_kid')
class EpKid extends ModelBase<EpKid> {
  @Primary()
  public Id: number;

  public Name: string;

  public parent_id: number;

  @SoftDelete()
  public DeletedAt: DateTime;

  @BelongsTo('EpParent', 'parent_id', 'Id')
  public Parent: SingleRelation<EpParent>;

  @HasManyToMany(EpKidTag, EpTag, { targetModelPKey: 'Id', sourceModelPKey: 'Id', junctionModelTargetPk: 'tag_id', junctionModelSourcePk: 'kid_id' })
  public Tags: Relation<EpTag, EpKid>;
}

@Connection('sqlite')
@Model('ep_parent')
class EpParent extends ModelBase<EpParent> {
  @Primary()
  public Id: number;

  public Name: string;

  @SoftDelete()
  public DeletedAt: DateTime;

  @HasMany(EpKid, { foreignKey: 'parent_id' })
  public Kids: Relation<EpKid, EpParent>;
}

@Connection('sqlite')
@Model('ep_node')
class EpNode extends ModelBase<EpNode> {
  @Primary()
  public Id: number;

  public Name: string;

  @SoftDelete()
  public DeletedAt: DateTime;

  @Recursive()
  @HasMany('EpNode', { foreignKey: 'parent_id' })
  public Children: Relation<EpNode, EpNode>;
}

const STAMP = '2026-01-01T00:00:00.000Z';

const names = (rows: Iterable<{ Name: string }>) => [...rows].map((r) => r.Name).sort();

describe('sqlite eager populate of a soft-deleted or archived target', function () {
  this.timeout(25000);

  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');

    const orm = await DI.resolve(Orm);
    const connection = orm.Connections.get('sqlite') as SqliteOrmDriver;
    const run = (sql: string, context: QueryContext) => connection.executeOnDb(sql, [], context);
    await run('CREATE TABLE ep_parent (Id INTEGER PRIMARY KEY, Name TEXT NOT NULL, DeletedAt TEXT NULL)', QueryContext.Schema);
    await run('CREATE TABLE ep_kid (Id INTEGER PRIMARY KEY, parent_id INTEGER NULL, Name TEXT NOT NULL, DeletedAt TEXT NULL)', QueryContext.Schema);
    await run('CREATE TABLE ep_tag (Id INTEGER PRIMARY KEY, Name TEXT NOT NULL, ArchivedAt TEXT NULL)', QueryContext.Schema);
    await run('CREATE TABLE ep_kid_tag (Id INTEGER PRIMARY KEY, kid_id INTEGER NOT NULL, tag_id INTEGER NOT NULL, DeletedAt TEXT NULL, ArchivedAt TEXT NULL)', QueryContext.Schema);
    await run('CREATE TABLE ep_node (Id INTEGER PRIMARY KEY, parent_id INTEGER NULL, Name TEXT NOT NULL, DeletedAt TEXT NULL)', QueryContext.Schema);
    await run(`INSERT INTO ep_parent VALUES (1, 'alive', NULL), (2, 'gone', '${STAMP}')`, QueryContext.Insert);
    await run(`INSERT INTO ep_kid VALUES (1, 1, 'k-alive', NULL), (2, 1, 'k-gone', '${STAMP}'), (3, 2, 'k-of-gone', NULL)`, QueryContext.Insert);
    await run(`INSERT INTO ep_tag VALUES (1, 't-alive', NULL), (2, 't-archived', '${STAMP}'), (3, 't-unlinked', NULL), (4, 't-shelved', NULL)`, QueryContext.Insert);
    // kid 3's link to t-unlinked is soft-deleted, its link to t-shelved archived
    await run(`INSERT INTO ep_kid_tag VALUES (1, 1, 1, NULL, NULL), (2, 1, 2, NULL, NULL), (3, 3, 1, NULL, NULL), (4, 3, 3, '${STAMP}', NULL), (5, 3, 4, NULL, '${STAMP}')`, QueryContext.Insert);
    // root -> a (deleted) -> a1 ; root -> b -> b1 (deleted), b2
    await run(`INSERT INTO ep_node VALUES (1, NULL, 'root', NULL), (2, 1, 'a', '${STAMP}'), (3, 1, 'b', NULL), (4, 2, 'a1', NULL), (5, 3, 'b1', '${STAMP}'), (6, 3, 'b2', NULL)`, QueryContext.Insert);
    await orm.reloadTableInfo({ models: [EpParent, EpKid, EpTag, EpKidTag, EpNode] });
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('has-many returns no soft-deleted member', async () => {
    const parent = await EpParent.where('Id', 1).populate('Kids').first();
    if (!parent) throw new Error('parent 1 is missing');

    expect(names(parent.Kids)).to.deep.eq(['k-alive']);
  });

  it('belongs-to loads no soft-deleted parent and keeps the child row', async () => {
    const kids = await EpKid.query().populate('Parent');

    expect(names(kids)).to.deep.eq(['k-alive', 'k-of-gone']);
    expect(kids.find((k) => k.Id === 1)?.Parent.Value?.Name).to.eq('alive');
    expect(kids.find((k) => k.Id === 3)?.Parent.Value).to.eq(undefined);
  });

  it('many-to-many returns no archived target', async () => {
    const kid = await EpKid.where('Id', 1).populate('Tags').first();
    if (!kid) throw new Error('kid 1 is missing');

    expect(names(kid.Tags)).to.deep.eq(['t-alive']);
  });

  it('@Recursive() returns neither a soft-deleted node nor the nodes under it', async () => {
    const root = await EpNode.where('Id', 1).populate('Children').first();
    if (!root) throw new Error('node 1 is missing');

    expect(names(root.Children)).to.deep.eq(['b']);
    expect(names(root.Children[0].Children)).to.deep.eq(['b2']);
  });

  it('a belongs-to nested under a has-many keeps a live parent', async () => {
    const parent = await EpParent.where('Id', 1)
      .populate('Kids', function () {
        this.populate('Parent');
      })
      .first();
    if (!parent) throw new Error('parent 1 is missing');

    expect([...parent.Kids].map((k) => k.Parent.Value?.Name)).to.deep.eq(['alive']);
  });

  it('a lazy many-to-many populate returns no archived target', async () => {
    const kid = await EpKid.where('Id', 1).first();
    if (!kid) throw new Error('kid 1 is missing');
    await kid.Tags.populate();

    expect(names(kid.Tags)).to.deep.eq(['t-alive']);
  });

  it('a dotted where() on a belongs-to matches no soft-deleted parent', async () => {
    expect(await EpKid.where('Parent.Name', 'gone')).to.deep.eq([]);
    expect(names(await EpKid.where('Parent.Name', 'alive'))).to.deep.eq(['k-alive']);
  });

  it('an eager many-to-many skips a soft-deleted and an archived link', async () => {
    const kid = await EpKid.where('Id', 3).populate('Tags').first();
    if (!kid) throw new Error('kid 3 is missing');

    expect(names(kid.Tags)).to.deep.eq(['t-alive']);
  });

  it('a lazy many-to-many skips a soft-deleted and an archived link, as the eager one does', async () => {
    const kid = await EpKid.where('Id', 3).first();
    if (!kid) throw new Error('kid 3 is missing');
    await kid.Tags.populate();

    expect(names(kid.Tags)).to.deep.eq(['t-alive']);
  });

  it('withDeleted() in a has-many populate callback returns soft-deleted members too', async () => {
    const parent = await EpParent.where('Id', 1)
      .populate('Kids', function () {
        this.withDeleted();
      })
      .first();
    if (!parent) throw new Error('parent 1 is missing');

    expect(names(parent.Kids)).to.deep.eq(['k-alive', 'k-gone']);
  });

  it('withDeleted() in a belongs-to populate callback loads a soft-deleted parent', async () => {
    const kid = await EpKid.where('Id', 3)
      .populate('Parent', function () {
        this.withDeleted();
      })
      .first();

    expect(kid?.Parent.Value?.Name).to.eq('gone');
  });

  it('withArchived() in a many-to-many populate callback returns archived targets too', async () => {
    const kid = await EpKid.where('Id', 1)
      .populate('Tags', function () {
        this.withArchived();
      })
      .first();
    if (!kid) throw new Error('kid 1 is missing');

    expect(names(kid.Tags)).to.deep.eq(['t-alive', 't-archived']);
  });

  it('an orWhere() in a many-to-many populate callback does not reach a soft-deleted link', async () => {
    const kid = await EpKid.where('Id', 3)
      .populate('Tags', function () {
        this.where('Name', 't-alive').orWhere('Name', 't-unlinked');
      })
      .first();
    if (!kid) throw new Error('kid 3 is missing');

    expect(names(kid.Tags)).to.deep.eq(['t-alive']);
  });

  it('withDeleted() in a many-to-many populate callback still skips a soft-deleted link', async () => {
    const kid = await EpKid.where('Id', 3)
      .populate('Tags', function () {
        this.withDeleted();
      })
      .first();
    if (!kid) throw new Error('kid 3 is missing');

    expect(names(kid.Tags)).to.deep.eq(['t-alive']);
  });
});
