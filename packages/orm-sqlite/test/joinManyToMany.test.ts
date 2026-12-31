import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { BelongsTo, Connection, HasMany, HasManyToMany, Model, ModelBase, Orm, Primary, QueryContext, QueryMiddleware, Relation, SingleRelation, SoftDelete } from '@spinajs/orm';
import type { ICompilerOutput, IQueryJoin, ISelectQueryBuilder } from '@spinajs/orm';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import 'mocha';
import '@spinajs/log';

import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf } from './common.js';

@Connection('sqlite')
@Model('jm_label')
class JmLabel extends ModelBase<JmLabel> {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('sqlite')
@Model('jm_book_label')
class JmBookLabel extends ModelBase<JmBookLabel> {
  @Primary()
  public Id: number;

  public book_id: number;

  public label_id: number;
}

@Connection('sqlite')
@Model('jm_book_sticker')
class JmBookSticker extends ModelBase<JmBookSticker> {
  @Primary()
  public Id: number;

  public book_id: number;

  public label_id: number;

  @SoftDelete()
  public DeletedAt: DateTime;
}

@Connection('sqlite')
@Model('jm_note')
class JmNote extends ModelBase<JmNote> {
  @Primary()
  public Id: number;

  public Text: string;

  public book_id: number;
}

@Connection('sqlite')
@Model('jm_book')
class JmBook extends ModelBase<JmBook> {
  @Primary()
  public Id: number;

  public Title: string;

  @HasManyToMany(JmBookLabel, JmLabel, { junctionModelSourcePk: 'book_id', junctionModelTargetPk: 'label_id' })
  public Labels: Relation<JmLabel, JmBook>;

  @HasManyToMany(JmBookSticker, JmLabel, { junctionModelSourcePk: 'book_id', junctionModelTargetPk: 'label_id' })
  public Stickers: Relation<JmLabel, JmBook>;

  @HasMany(JmNote, { foreignKey: 'book_id' })
  public Notes: Relation<JmNote, JmBook>;
}

@Connection('sqlite')
@Model('jm_shelf')
class JmShelf extends ModelBase<JmShelf> {
  @Primary()
  public Id: number;

  public main_id: number;

  public spare_id: number;

  @BelongsTo(JmBook, 'main_id')
  public Main: SingleRelation<JmBook>;

  @BelongsTo(JmBook, 'spare_id')
  public Spare: SingleRelation<JmBook>;
}

function sql(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): string {
  const out = query.toDB();
  return String((Array.isArray(out) ? out[0] : out).expression);
}

describe('sqlite join by a relation name', function () {
  this.timeout(25000);

  let connection: SqliteOrmDriver;

  const labelled = (rows: unknown) => (rows as Array<{ Id: number; Label: string | null }>).map((r) => [r.Id, r.Label]);

  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');

    const orm = await DI.resolve(Orm);
    connection = orm.Connections.get('sqlite') as SqliteOrmDriver;
    for (const table of ['jm_book (Id INTEGER PRIMARY KEY, Title TEXT)', 'jm_label (Id INTEGER PRIMARY KEY, Name TEXT)', 'jm_book_label (Id INTEGER PRIMARY KEY, book_id INTEGER, label_id INTEGER)', 'jm_book_sticker (Id INTEGER PRIMARY KEY, book_id INTEGER, label_id INTEGER, DeletedAt TEXT)', 'jm_note (Id INTEGER PRIMARY KEY, Text TEXT, book_id INTEGER)', 'jm_shelf (Id INTEGER PRIMARY KEY, main_id INTEGER, spare_id INTEGER)']) {
      await connection.executeOnDb(`CREATE TABLE ${table}`, [], QueryContext.Schema);
    }
    // Book 3 has no label, although a label has the id 3.
    for (const rows of ["jm_book VALUES (1, 'a'), (2, 'b'), (3, 'c')", "jm_label VALUES (3, 'red'), (4, 'blue')", 'jm_book_label (book_id, label_id) VALUES (1, 3), (1, 4), (2, 4)', "jm_book_sticker (book_id, label_id, DeletedAt) VALUES (1, 3, NULL), (1, 4, '2026-01-01 00:00:00'), (2, 4, '2026-01-01 00:00:00')", "jm_note (Text, book_id) VALUES ('n', 1)", 'jm_shelf VALUES (1, 1, 2)']) {
      await connection.executeOnDb(`INSERT INTO ${rows}`, [], QueryContext.Insert);
    }
    await orm.reloadTableInfo({ models: [JmBook, JmLabel, JmBookLabel, JmBookSticker, JmNote, JmShelf] });
  });

  afterEach(() => {
    DI.clearCache();
  });

  describe('of a many-to-many relation', () => {
    it('an inner join returns one row per link', async () => {
      const rows = await JmBook.query()
        .select('Id')
        .innerJoin<JmLabel>('Labels', undefined, function () {
          this.select('Name', 'Label');
        })
        .asRaw();

      expect(labelled(rows)).to.have.deep.members([
        [1, 'blue'],
        [1, 'red'],
        [2, 'blue'],
      ]);
    });

    it('a left join keeps the rows without a link, and the callback conditions stay in the ON of the target', async () => {
      const rows = await JmBook.query()
        .select('Id')
        .leftJoin<JmLabel>(
          'Labels',
          function () {
            this.where('Name', 'red');
          },
          function () {
            this.select('Name', 'Label');
          },
        )
        .asRaw();

      expect(labelled(rows)).to.have.deep.members([
        [1, null],
        [1, 'red'],
        [2, null],
        [3, null],
      ]);
    });

    it('does not join a soft-deleted link, and a left join keeps the row it belonged to', async () => {
      function label(this: ISelectQueryBuilder<JmLabel>) {
        this.select('Name', 'Label');
      }

      const inner = await JmBook.query().select('Id').innerJoin<JmLabel>('Stickers', undefined, label).asRaw();
      const left = await JmBook.query().select('Id').leftJoin<JmLabel>('Stickers', undefined, label).asRaw();

      expect(labelled(inner)).to.deep.eq([[1, 'red']]);
      expect(labelled(left)).to.have.deep.members([
        [1, 'red'],
        [2, null],
        [3, null],
      ]);
    });

    it('goes through the junction table, by relation name and by model class, also on a clone', () => {
      const expected = 'INNER JOIN `jm_book_label` as `$Labels_link$` ON `$jm_book$`.`Id` = `$Labels_link$`.`book_id` ' + 'INNER JOIN `jm_label` as `$JmLabel$` ON `$Labels_link$`.`label_id` = `$JmLabel$`.`Id`';

      expect(sql(JmBook.query().innerJoin('Labels'))).to.contain(expected);
      expect(sql(JmBook.query().innerJoin(JmLabel))).to.contain(expected);
      expect(sql(JmBook.query().innerJoin('Labels').clone())).to.contain(expected);
    });

    it('works in the callbacks of two populates of one query', async () => {
      const shelf = await JmShelf.where('Id', 1)
        .populate('Main', function () {
          this.innerJoin<JmLabel>('Labels', function () {
            this.where('Name', 'red');
          });
        })
        .populate('Spare', function () {
          this.innerJoin<JmLabel>('Labels', function () {
            this.where('Name', 'red');
          });
        })
        .firstOrFail();

      expect(shelf.Main.Value?.Title).to.eq('a');
      expect(shelf.Spare.Value).to.eq(undefined);
    });

    it('a query middleware is asked for the junction table and for the target', () => {
      const seen: IQueryJoin[] = [];
      class SeesJoins extends QueryMiddleware {
        public onJoin(join: IQueryJoin): void {
          seen.push(join);
        }
      }

      sql(JmBook.query().innerJoin('Labels').attachMiddleware(new SeesJoins()));

      expect(seen.map((j) => [j.table, j.alias, j.model, j.relation?.Name])).to.deep.eq([
        ['jm_book_label', '$Labels_link$', JmBookLabel, undefined],
        ['jm_label', '$JmLabel$', JmLabel, 'Labels'],
      ]);
    });
  });

  it('finds the relation whatever the letter case, as populate() does', () => {
    expect(sql(JmBook.query().leftJoin('notes'))).to.eq(sql(JmBook.query().leftJoin('Notes')));
    expect(() => JmBook.query().leftJoin('Nothing')).to.throw('Cannot find relation Nothing in model JmBook');
  });

  it('runs the query callback without a where callback', async () => {
    const rows = await JmBook.query()
      .select('Id')
      .innerJoin<JmNote>('Notes', undefined, function () {
        this.select('Text', 'Label');
      })
      .asRaw();

    expect(labelled(rows)).to.deep.eq([[1, 'n']]);
  });
});
