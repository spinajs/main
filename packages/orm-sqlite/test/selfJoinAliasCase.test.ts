import { DI } from '@spinajs/di';
import { BelongsTo, Connection, HasMany, Model, ModelBase, Primary, Relation, SingleRelation } from '@spinajs/orm';
import type { ICompilerOutput, ISelectQueryBuilder } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import { db } from './common.js';
import { bootUow, registerUowConnection } from './uowFixture.js';

// The table is the class name in lower case: the source alias comes from the table, the joined one from the class.
@Connection('sqlite')
@Model('sjfolder')
class SjFolder extends ModelBase {
  @Primary()
  public Id: number;

  public name: string;

  public parent_id: number | null;

  @BelongsTo('SjFolder', 'parent_id', 'Id')
  public Parent: SingleRelation<SjFolder>;

  @HasMany('SjFolder', { foreignKey: 'parent_id', primaryKey: 'Id' })
  public Children: Relation<SjFolder, SjFolder>;
}

// A belongs-to relation named like its model: the populate joins it as `$SjOwner$`.
@Connection('sqlite')
@Model('sjfolder')
class SjOwner extends ModelBase {
  @Primary()
  public Id: number;

  public name: string;

  public parent_id: number | null;

  @BelongsTo('SjOwner', 'parent_id', 'Id')
  public SjOwner: SingleRelation<SjOwner>;
}

// The table is the class name exactly.
@Connection('sqlite')
@Model('SjNode')
class SjNode extends ModelBase {
  @Primary()
  public Id: number;

  public name: string;

  public parent_id: number | null;

  @BelongsTo('SjNode', 'parent_id', 'Id')
  public Parent: SingleRelation<SjNode>;
}

const ROWS = [
  { Id: 1, name: 'root', parent_id: null },
  { Id: 2, name: 'docs', parent_id: 1 },
  { Id: 3, name: 'img', parent_id: 2 },
];

function sql(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): string {
  const out = query.toDB();
  return String((Array.isArray(out) ? out[0] : out).expression);
}

/** The aliases a statement declares with `as`, lower-cased as SQLite compares them. */
function declaredAliases(statement: string): string[] {
  return [...statement.matchAll(/ as `([^`]+)`/g)].map((m) => m[1].toLowerCase());
}

// A select callback runs only next to a where callback.
const anyParent = () => undefined;
const parentName = function (this: ISelectQueryBuilder<unknown>) {
  this.select('name', 'parent_name');
};

describe('a self join whose table and model differ only in letter case', function () {
  this.timeout(60000);

  before(() => registerUowConnection());

  beforeEach(async () => {
    await bootUow();
    const sqlite = db().Connections.get('sqlite')!;
    for (const table of ['sjfolder', 'SjNode']) {
      await sqlite.schema().createTable(table, (t) => {
        t.int('Id').primaryKey().autoIncrement();
        t.string('name');
        t.int('parent_id');
      });
      await sqlite.insert().into(table).values(ROWS);
    }
    await db().reloadTableInfo();
  });

  afterEach(() => DI.clearCache());

  it('declares two aliases SQLite tells apart', () => {
    const aliases = declaredAliases(sql(SjFolder.query().leftJoin('Parent')));

    expect(aliases).to.have.length(2);
    expect(new Set(aliases).size, aliases.join(', ')).to.equal(2);
  });

  it('leftJoin() reads each folder with its own parent', async () => {
    const rows = await SjFolder.query().select('*').leftJoin('Parent', anyParent, parentName).asRaw<Array<{ Id: number; parent_name: string | null }>>();

    expect(rows.map((r) => [r.Id, r.parent_name]).sort()).to.deep.equal([
      [1, null],
      [2, 'root'],
      [3, 'docs'],
    ]);
  });

  it('innerJoin() reads each folder with its own parent', async () => {
    const rows = await SjFolder.query().select('*').innerJoin('Parent', anyParent, parentName).asRaw<Array<{ Id: number; parent_name: string }>>();

    expect(rows.map((r) => [r.Id, r.parent_name]).sort()).to.deep.equal([
      [2, 'root'],
      [3, 'docs'],
    ]);
  });

  it('a table named exactly like its model joins itself too', async () => {
    const rows = await SjNode.query().select('*').innerJoin('Parent', anyParent, parentName).asRaw<Array<{ Id: number; parent_name: string }>>();

    expect(rows.map((r) => [r.Id, r.parent_name]).sort()).to.deep.equal([
      [2, 'root'],
      [3, 'docs'],
    ]);
  });

  it('an alias given to the query is kept', () => {
    const statement = sql(SjFolder.query().setAlias('$f$').leftJoin('Parent'));

    expect(statement).to.contain(' as `$f$`');
    expect(statement).to.contain(' as `$SjFolder$`');
  });

  it('steps past every alias a join already took', () => {
    const query = SjFolder.query()
      .leftJoin({ joinModel: SjFolder, joinTableAlias: '$sjfolder_1$', joinTableForeignKey: 'parent_id', sourceTablePrimaryKey: 'Id' })
      .leftJoin('Parent');

    expect(sql(query)).to.match(/ FROM \S+ as `\$sjfolder_2\$` /);
  });

  // The populate names the query after its model, as the join names the joined side.
  it('a self relation populated and joined declares no alias twice', () => {
    const aliases = declaredAliases(sql(SjFolder.query().populate('Parent').leftJoin('Parent')));

    expect(new Set(aliases).size, aliases.join(', ')).to.equal(aliases.length);
  });

  it('a self relation populated and joined reads each folder with its parent twice', async () => {
    const rows = await SjFolder.query().select('*').populate('Parent').innerJoin('Parent', anyParent, parentName).asRaw<Array<Record<string, unknown>>>();

    expect(rows.map((r) => [r.Id, r['$Parent$.name'], r.parent_name]).sort()).to.deep.equal([
      [2, 'root', 'root'],
      [3, 'docs', 'docs'],
    ]);
  });

  it('a populated query steps past every alias its joins took, in any letter case', () => {
    const join = (joinTableAlias: string) => ({ joinModel: SjFolder, joinTableAlias, joinTableForeignKey: 'parent_id', sourceTablePrimaryKey: 'Id' });
    const query = SjFolder.query().populate('Parent').leftJoin(join('$sjfolder$')).leftJoin(join('$SJFOLDER_1$'));

    expect(sql(query)).to.match(/ FROM \S+ as `\$SjFolder_2\$` /);
  });

  it('a self has-many populated and a self relation joined reads each folder with its parent and children', async () => {
    const rows = await SjFolder.query().select('*').populate('Children').innerJoin('Parent', anyParent, parentName);

    expect(rows.map((r) => [r.Id, r.Children.length]).sort()).to.deep.equal([
      [2, 1],
      [3, 0],
    ]);
  });

  it('a belongs-to relation named like its model populates', async () => {
    const rows = await SjOwner.query().populate('SjOwner');

    expect(rows.map((r) => [r.Id, r.SjOwner.Value?.name ?? null]).sort()).to.deep.equal([
      [1, null],
      [2, 'root'],
      [3, 'docs'],
    ]);
  });
});
