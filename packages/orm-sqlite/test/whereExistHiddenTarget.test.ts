import { DI } from '@spinajs/di';
import { Archived, Connection, HasManyToMany, Model, ModelBase, Primary, QueryContext, Relation, SoftDelete } from '@spinajs/orm';
import type { IWhereBuilder } from '@spinajs/orm';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import 'mocha';
import type { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, registerUowConnection } from './uowFixture.js';

@Connection('sqlite')
@Model('eh_related')
class EhRelated extends ModelBase<EhRelated> {
  @Primary()
  public Id: number;

  public tag_id: number;

  public related_id: number;
}

@Connection('sqlite')
@Model('eh_tag')
class EhTag extends ModelBase<EhTag> {
  @Primary()
  public Id: number;

  public Name: string;

  @SoftDelete()
  public DeletedAt: DateTime;

  @Archived()
  public ArchivedAt: DateTime;

  @HasManyToMany(EhRelated, 'EhTag', { targetModelPKey: 'Id', sourceModelPKey: 'Id', junctionModelTargetPk: 'related_id', junctionModelSourcePk: 'tag_id' })
  public Related: Relation<EhTag, EhTag>;
}

@Connection('sqlite')
@Model('eh_post_tag')
class EhPostTag extends ModelBase<EhPostTag> {
  @Primary()
  public Id: number;

  public post_id: number;

  public tag_id: number;
}

@Connection('sqlite')
@Model('eh_post')
class EhPost extends ModelBase<EhPost> {
  @Primary()
  public Id: number;

  public Name: string;

  @HasManyToMany(EhPostTag, EhTag, { targetModelPKey: 'Id', sourceModelPKey: 'Id', junctionModelTargetPk: 'tag_id', junctionModelSourcePk: 'post_id' })
  public Tags: Relation<EhTag, EhPost>;
}

const STAMP = '2026-01-01T00:00:00.000Z';

const names = (rows: Iterable<{ Name: string }>) => [...rows].map((r) => r.Name).sort();

describe('sqlite: whereExist() with a callback on a many-to-many relation skips a deleted or archived target', function () {
  this.timeout(10000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    const connection = db().Connections.get('sqlite') as SqliteOrmDriver;
    const run = (sql: string) => connection.executeOnDb(sql, [], QueryContext.Schema);
    await run('CREATE TABLE eh_tag (Id INTEGER PRIMARY KEY, Name TEXT NOT NULL, DeletedAt TEXT NULL, ArchivedAt TEXT NULL)');
    await run('CREATE TABLE eh_related (Id INTEGER PRIMARY KEY, tag_id INTEGER NOT NULL, related_id INTEGER NOT NULL)');
    await run('CREATE TABLE eh_post (Id INTEGER PRIMARY KEY, Name TEXT NOT NULL)');
    await run('CREATE TABLE eh_post_tag (Id INTEGER PRIMARY KEY, post_id INTEGER NOT NULL, tag_id INTEGER NOT NULL)');
    await db().reloadTableInfo();
    await run(`INSERT INTO eh_tag VALUES (1, 'a', NULL, NULL), (2, 'a', '${STAMP}', NULL), (3, 'a', NULL, '${STAMP}')`);
    await run("INSERT INTO eh_post VALUES (1, 'live'), (2, 'deleted'), (3, 'archived'), (4, 'untagged')");
    await run('INSERT INTO eh_post_tag VALUES (1, 1, 1), (2, 2, 2), (3, 3, 3)');
    // the live tag is related to the deleted one only
    await run('INSERT INTO eh_related VALUES (1, 1, 2)');
  });

  after(() => DI.clearCache());

  const named = function (this: IWhereBuilder<EhTag>) {
    this.where('Name', 'a');
  };

  it('whereExist() and its negation', async () => {
    expect(names(await EhPost.query().whereExist('Tags', named))).to.deep.eq(['live']);
    expect(names(await EhPost.query().whereNotExists('Tags', named))).to.deep.eq(['archived', 'deleted', 'untagged']);
  });

  it('an empty callback', async () => {
    expect(names(await EhPost.query().whereExist('Tags', () => undefined))).to.deep.eq(['live']);
  });

  it('an OR in the callback does not reach past the filter', async () => {
    const either = function (this: IWhereBuilder<EhTag>) {
      this.where('Name', 'b').orWhere('Name', 'a');
    };

    expect(names(await EhPost.query().whereExist('Tags', either))).to.deep.eq(['live']);
  });

  it('a dotted column under orWhere() and the object form', async () => {
    expect(names(await EhPost.query().where('Id', -1).orWhere('Tags.Name', 'a'))).to.deep.eq(['live']);
    expect(names(await EhPost.query().where({ Tags: [{ Name: 'a' }] }))).to.deep.eq(['live']);
  });

  it('a relation of the target back to its own model', async () => {
    const related = function (this: IWhereBuilder<EhTag>) {
      this.whereExist('Related', named);
    };

    expect(names(await EhPost.query().whereExist('Tags', related))).to.deep.eq([]);
  });

  it('a clone', async () => {
    expect(names(await EhPost.query().whereExist('Tags', named).clone())).to.deep.eq(['live']);
  });

  it('without a callback the links alone are tested', async () => {
    expect(names(await EhPost.query().whereExist('Tags'))).to.deep.eq(['archived', 'deleted', 'live']);
  });
});
