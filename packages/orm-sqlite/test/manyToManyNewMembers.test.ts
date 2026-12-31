import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Connection, HasManyToMany, Model, ModelBase, Orm, Primary, QueryContext, Relation, SoftDelete } from '@spinajs/orm';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import 'mocha';
import '@spinajs/log';

import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf } from './common.js';
import { captureStatements } from './uowFixture.js';

@Connection('sqlite')
@Model('nm_label')
class NmLabel extends ModelBase<NmLabel> {
  @Primary({ generated: 'uuid' })
  public Id: string;

  public Name: string;
}

@Connection('sqlite')
@Model('nm_tag')
class NmTag extends ModelBase<NmTag> {
  @Primary()
  public Id: number;

  public Name: string;

  @SoftDelete()
  public DeletedAt: DateTime;
}

@Connection('sqlite')
@Model('nm_post_label')
class NmPostLabel extends ModelBase<NmPostLabel> {
  @Primary()
  public Id: number;

  public post_id: number;

  public label_id: string;
}

@Connection('sqlite')
@Model('nm_post_tag')
class NmPostTag extends ModelBase<NmPostTag> {
  @Primary()
  public Id: number;

  public post_id: number;

  public tag_id: number;
}

@Connection('sqlite')
@Model('nm_post')
class NmPost extends ModelBase<NmPost> {
  @Primary()
  public Id: number;

  public Title: string;

  @HasManyToMany(NmPostLabel, NmLabel, { junctionModelSourcePk: 'post_id', junctionModelTargetPk: 'label_id' })
  public Labels: Relation<NmLabel, NmPost>;

  @HasManyToMany(NmPostTag, NmTag, { junctionModelSourcePk: 'post_id', junctionModelTargetPk: 'tag_id' })
  public Tags: Relation<NmTag, NmPost>;
}

describe('sqlite many-to-many: new members of a list', function () {
  this.timeout(25000);

  let connection: SqliteOrmDriver;

  const run = (sql: string) => connection.executeOnDb(sql, [], QueryContext.Insert);
  const read = (sql: string) => connection.executeOnDb(sql, [], QueryContext.Select);
  const tags = () => read('SELECT Id, Name FROM nm_tag ORDER BY Id');
  const tagLinks = () => read('SELECT post_id, tag_id FROM nm_post_tag ORDER BY Id');
  const post = () => NmPost.where('Id', 1).populate('Labels').populate('Tags').firstOrFail();

  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');

    const orm = await DI.resolve(Orm);
    connection = orm.Connections.get('sqlite') as SqliteOrmDriver;
    for (const table of ['nm_post (Id INTEGER PRIMARY KEY, Title TEXT)', 'nm_label (Id TEXT PRIMARY KEY, Name TEXT)', 'nm_tag (Id INTEGER PRIMARY KEY, Name TEXT, DeletedAt TEXT)', 'nm_post_label (Id INTEGER PRIMARY KEY, post_id INTEGER, label_id TEXT)', 'nm_post_tag (Id INTEGER PRIMARY KEY, post_id INTEGER, tag_id INTEGER)']) {
      await connection.executeOnDb(`CREATE TABLE ${table}`, [], QueryContext.Schema);
    }
    await run("INSERT INTO nm_post VALUES (1, 'first')");
    await run("INSERT INTO nm_tag VALUES (5, 'red', NULL), (6, 'gone', '2026-01-01 00:00:00')");
    await orm.reloadTableInfo({ models: [NmPost, NmLabel, NmTag, NmPostLabel, NmPostTag] });
  });

  afterEach(() => {
    DI.clearCache();
  });

  for (const write of ['update', 'sync'] as const) {
    describe(`${write}()`, () => {
      it('inserts a new member that has its uuid key already, and links it', async () => {
        const owner = await post();
        const label = new NmLabel({ Name: 'new' });
        owner.Labels.add(label);

        await owner.Labels[write]();
        await owner.Labels[write]();

        expect(await read('SELECT Id, Name FROM nm_label')).to.deep.eq([{ Id: label.Id, Name: 'new' }]);
        expect(await read('SELECT post_id, label_id FROM nm_post_label')).to.deep.eq([{ post_id: 1, label_id: label.Id }]);
        expect(label.IsNew).to.eq(false);
      });

      it('inserts a new member whose key no row has', async () => {
        const owner = await post();
        owner.Tags.add(new NmTag({ Id: 9, Name: 'nine' }));

        await owner.Tags[write]();

        expect(await tags()).to.deep.include({ Id: 9, Name: 'nine' });
        expect(await tagLinks()).to.deep.eq([{ post_id: 1, tag_id: 9 }]);
      });

      it('takes a new member with the key of a stored row as a reference: the row is linked and stays as it is', async () => {
        const owner = await post();
        owner.Tags.add(new NmTag({ Id: 5, Name: 'renamed' }));
        owner.Tags.add(new NmTag({ Id: 6 }));

        await owner.Tags[write]();
        await owner.Tags[write]();

        expect(await tags()).to.deep.eq([
          { Id: 5, Name: 'red' },
          { Id: 6, Name: 'gone' },
        ]);
        expect(await tagLinks()).to.deep.eq([
          { post_id: 1, tag_id: 5 },
          { post_id: 1, tag_id: 6 },
        ]);
      });

      it('writes a new member without a key with a plain insert', async () => {
        const owner = await post();
        owner.Tags.add(new NmTag({ Name: 'auto' }));

        const capture = captureStatements();
        await owner.Tags[write]();
        capture.restore();

        const inserts = capture.statements.filter((s) => s.expression.includes('nm_tag') && s.expression.startsWith('INSERT'));
        expect(inserts).to.have.length(1);
        expect(inserts[0].expression).not.to.contain('ON CONFLICT');
        expect(await tagLinks()).to.deep.eq([{ post_id: 1, tag_id: 7 }]);
      });
    });
  }

  for (const write of ['update', 'sync'] as const) {
    for (const retry of ['sync', 'save'] as const) {
      it(`a failed ${write}() leaves a member with a key new, and ${retry}() then stores it with its link`, async () => {
        const owner = await post();
        const label = new NmLabel({ Name: 'new' });
        owner.Labels.add(label);

        await run("CREATE TRIGGER nm_refuse BEFORE INSERT ON nm_post_label BEGIN SELECT RAISE(ABORT, 'refused'); END");
        await owner.Labels[write]().then(
          () => expect.fail('the write of the link was not refused'),
          (err: Error) => expect(err.message).to.contain('refused'),
        );
        await run('DROP TRIGGER nm_refuse');
        expect(await read('SELECT Id FROM nm_label')).to.deep.eq([]);
        expect(label.IsNew).to.eq(true);

        await (retry === 'save' ? owner.save() : owner.Labels.sync());

        expect(await read('SELECT Id, Name FROM nm_label')).to.deep.eq([{ Id: label.Id, Name: 'new' }]);
        expect(await read('SELECT post_id, label_id FROM nm_post_label')).to.deep.eq([{ post_id: 1, label_id: label.Id }]);
      });
    }
  }

  for (const write of ['update', 'sync', 'save'] as const) {
    it(`${write}() links a member once when the list holds it twice`, async () => {
      const owner = await post();
      const fresh = new NmTag({ Name: 'auto' });
      owner.Tags.push(await NmTag.getOrFail(5), await NmTag.getOrFail(5), fresh, fresh);

      await (write === 'save' ? owner.save() : owner.Tags[write]());

      expect(await tagLinks()).to.deep.eq([
        { post_id: 1, tag_id: 5 },
        { post_id: 1, tag_id: 7 },
      ]);
    });
  }
});
