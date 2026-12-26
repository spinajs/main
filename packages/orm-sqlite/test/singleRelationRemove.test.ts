import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { BelongsTo, Connection, Model, ModelBase, Orm, Primary, QueryContext, SingleRelation } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';

import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf } from './common.js';

@Connection('sqlite')
@Model('srr_file')
class SrrFile extends ModelBase<SrrFile> {
  @Primary()
  public Id: number;
}

@Connection('sqlite')
@Model('srr_user')
class SrrUser extends ModelBase<SrrUser> {
  @Primary()
  public Id: number;

  public avatar_id: number | null;

  @BelongsTo(SrrFile, 'avatar_id')
  public Avatar: SingleRelation<SrrFile>;
}

@Connection('sqlite')
@Model('srr_badge')
class SrrBadge extends ModelBase<SrrBadge> {
  @Primary()
  public Id: number;

  public file_id: number;

  @BelongsTo(SrrFile, 'file_id')
  public File: SingleRelation<SrrFile>;
}

describe('sqlite SingleRelation.remove() under a foreign key constraint', function () {
  this.timeout(25000);

  before(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');

    const orm = await DI.resolve(Orm);
    const connection = orm.Connections.get('sqlite') as SqliteOrmDriver;
    await connection.executeOnDb('PRAGMA foreign_keys = ON', [], QueryContext.Schema);
    await connection.executeOnDb('CREATE TABLE srr_file (Id INTEGER PRIMARY KEY)', [], QueryContext.Schema);
    await connection.executeOnDb('CREATE TABLE srr_user (Id INTEGER PRIMARY KEY, avatar_id INTEGER NULL REFERENCES srr_file (Id))', [], QueryContext.Schema);
    await connection.executeOnDb('CREATE TABLE srr_badge (Id INTEGER PRIMARY KEY, file_id INTEGER NOT NULL REFERENCES srr_file (Id) ON DELETE CASCADE)', [], QueryContext.Schema);
    await connection.executeOnDb('INSERT INTO srr_file VALUES (5)', [], QueryContext.Insert);
    await connection.executeOnDb('INSERT INTO srr_user VALUES (1, 5)', [], QueryContext.Insert);
    await orm.reloadTableInfo({ models: [SrrFile, SrrUser, SrrBadge] });
  });

  after(() => {
    DI.clearCache();
  });

  it('clears the foreign key, then deletes the target', async () => {
    const user = await SrrUser.where('Id', 1).populate('Avatar').firstOrFail();

    await user.Avatar.remove();

    expect(await SrrFile.query()).to.have.length(0);
    expect((await SrrUser.getOrFail(1)).avatar_id).to.eq(null);
  });

  it('deletes the target of a NOT NULL key whose constraint cascades, the owner with it', async () => {
    await SrrFile.insert({ Id: 6 });
    await SrrBadge.insert({ Id: 1, file_id: 6 });
    const badge = await SrrBadge.where('Id', 1).populate('File').firstOrFail();

    await badge.File.remove();

    expect(await SrrFile.where('Id', 6)).to.have.length(0);
    expect(await SrrBadge.query()).to.have.length(0);
  });
});
