import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Connection, HasMany, HasManyToMany, Model, ModelBase, Orm, Primary, QueryContext, Recursive, Relation } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';

import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf, db } from './common.js';

@Connection('sqlite')
@Model('rkt_child')
class RktChild extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;

  public owner_id: string;

  public owner_code: string;

  public owner_ref: number;
}

@Connection('sqlite')
@Model('rkt_tag')
class RktTag extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('sqlite')
@Model('rkt_link')
class RktLink extends ModelBase {
  @Primary()
  public Id: number;

  public owner_id: string;

  public tag_id: number;
}

// The owner's key is INTEGER; every column pointing at it is TEXT, so a key hydrates as 1 on one side and '1' on the other.
@Connection('sqlite')
@Model('rkt_owner')
class RktOwner extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;

  public Code: string;

  public Ref: string;

  @HasMany(RktChild, { foreignKey: 'owner_id', primaryKey: 'Id' })
  public Items: Relation<RktChild, RktOwner>;

  @HasMany(RktChild, { foreignKey: 'owner_code', primaryKey: 'Code' })
  public ByCode: Relation<RktChild, RktOwner>;

  @HasMany(RktChild, { foreignKey: 'owner_ref', primaryKey: 'Ref' })
  public ByRef: Relation<RktChild, RktOwner>;

  @HasManyToMany(RktLink, RktTag, { targetModelPKey: 'Id', sourceModelPKey: 'Id', junctionModelTargetPk: 'tag_id', junctionModelSourcePk: 'owner_id' })
  public Tags: Relation<RktTag, RktOwner>;
}

@Connection('sqlite')
@Model('rkt_num_link')
class RktNumLink extends ModelBase {
  @Primary()
  public Id: number;

  public owner_id: number;

  public tag_id: number;
}

// The mirror of RktOwner's tags: a TEXT owner key linked through an INTEGER junction column.
@Connection('sqlite')
@Model('rkt_text_owner')
class RktTextOwner extends ModelBase {
  @Primary()
  public Id: string;

  public Name: string;

  @HasManyToMany(RktNumLink, RktTag, { targetModelPKey: 'Id', sourceModelPKey: 'Id', junctionModelTargetPk: 'tag_id', junctionModelSourcePk: 'owner_id' })
  public Tags: Relation<RktTag, RktTextOwner>;
}

@Connection('sqlite')
@Model('rkt_node')
class RktNode extends ModelBase<RktNode> {
  @Primary()
  public Id: number;

  public Name: string;

  @Recursive()
  @HasMany('RktNode', { foreignKey: 'parent_id' })
  public Children: Relation<RktNode, RktNode>;
}

const names = (rows: Iterable<{ Name: string }>) => [...rows].map((r) => r.Name).sort();
const tree = (node: { Name: string; Children: Iterable<unknown> }): string[] => [node.Name, ...[...node.Children].flatMap((c) => tree(c as typeof node))];

describe('sqlite populate() whose relation keys hydrate as different types', function () {
  this.timeout(30000);

  before(() => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });

  beforeEach(async () => {
    await DI.resolve(Orm);
    const d = db().Connections.get('sqlite') as SqliteOrmDriver;
    const run = (sql: string) => d.executeOnDb(sql, [], QueryContext.Schema);

    await run('CREATE TABLE rkt_owner (Id INTEGER PRIMARY KEY, Name TEXT, Code TEXT, Ref TEXT)');
    await run('CREATE TABLE rkt_child (Id INTEGER PRIMARY KEY, Name TEXT, owner_id TEXT, owner_code TEXT, owner_ref INTEGER)');
    await run('CREATE TABLE rkt_tag (Id INTEGER PRIMARY KEY, Name TEXT)');
    await run('CREATE TABLE rkt_link (Id INTEGER PRIMARY KEY, owner_id TEXT, tag_id INTEGER)');
    await run('CREATE TABLE rkt_node (Id INTEGER PRIMARY KEY, Name TEXT, parent_id TEXT NULL)');
    await run('CREATE TABLE rkt_text_owner (Id TEXT PRIMARY KEY, Name TEXT)');
    await run('CREATE TABLE rkt_num_link (Id INTEGER PRIMARY KEY, owner_id INTEGER, tag_id INTEGER)');
    await db().reloadTableInfo();

    await run("INSERT INTO rkt_owner VALUES (1, 'o1', 'A', '20'), (2, 'o2', 'B', '10')");
    await run("INSERT INTO rkt_child VALUES (1, 'c1', '1', 'B', 10), (2, 'c2', '1', 'A', 20), (3, 'c3', '2', 'B', 20)");
    await run("INSERT INTO rkt_tag VALUES (1, 't1'), (2, 't2')");
    await run("INSERT INTO rkt_link VALUES (1, '1', 1), (2, '1', 2), (3, '2', 2)");
    await run("INSERT INTO rkt_node VALUES (1, 'root', NULL), (2, 'a', '1'), (3, 'b', '1'), (4, 'a1', '2')");
    await run("INSERT INTO rkt_text_owner VALUES ('1', 'x1'), ('2', 'x2')");
    await run('INSERT INTO rkt_num_link VALUES (1, 1, 2), (2, 2, 1), (3, 2, 2)');
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('a many-to-many with a TEXT owner key and an INTEGER junction column gives each owner its own targets', async () => {
    const owners = await RktTextOwner.query().orderBy('Id').populate('Tags');

    expect(owners.map((o) => names(o.Tags))).to.deep.equal([['t2'], ['t1', 't2']]);
  });

  it('a has-many with a TEXT foreign key gives each owner its own children', async () => {
    const owners = await RktOwner.query().orderBy('Id').populate('Items');

    expect(owners.map((o) => names(o.Items))).to.deep.equal([['c1', 'c2'], ['c3']]);
  });

  it('a has-many with a TEXT owner key and an INTEGER foreign key gives each owner its own children', async () => {
    const owners = await RktOwner.query().orderBy('Id').populate('ByRef');

    expect(owners.map((o) => names(o.ByRef))).to.deep.equal([['c2', 'c3'], ['c1']]);
  });

  it('a has-many on text keys on both sides still matches by value', async () => {
    const owners = await RktOwner.query().orderBy('Id').populate('ByCode');

    expect(owners.map((o) => names(o.ByCode))).to.deep.equal([['c2'], ['c1', 'c3']]);
  });

  it('a many-to-many with a TEXT junction column gives each owner its own targets', async () => {
    const owners = await RktOwner.query().orderBy('Id').populate('Tags');

    expect(owners.map((o) => names(o.Tags))).to.deep.equal([['t1', 't2'], ['t2']]);
  });

  it('a recursive populate with a TEXT parent column keeps the whole subtree', async () => {
    const root = await RktNode.query().where('Id', 1).populate('Children').first();

    expect(tree(root).sort()).to.deep.equal(['a', 'a1', 'b', 'root']);
    expect(names(root.Children)).to.deep.equal(['a', 'b']);
  });
});
