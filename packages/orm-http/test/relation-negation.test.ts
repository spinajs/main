import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { BelongsTo, Connection, HasMany, ICompilerOutput, Migration, Model, ModelBase, OrmDriver, OrmMigration, Primary, Relation, SingleRelation } from '@spinajs/orm';

import { Filterable } from '../src/decorators.js';
import { FilterableLogicalOperators, IColumnFilter, IFilterEntry } from '../src/interfaces.js';
import { installFilterStatics } from './filter-statics.js';
import { bootListFixture, idsOf } from './list-fixture.js';

@Migration('default')
export class RelationNegation_2026_12_17_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('rn_author', (table) => {
      table.int('Id').primaryKey().notNull();
      table.string('Name', 32);
    });
    await connection.schema().createTable('rn_book', (table) => {
      table.int('Id').primaryKey().notNull();
      table.int('AuthorId');
      table.string('Title', 32).notNull();
    });

    await connection.insert().into('rn_author').values({ Id: 1, Name: 'acme' });
    await connection.insert().into('rn_author').values({ Id: 2, Name: null });
    await connection.insert().into('rn_author').values({ Id: 3, Name: '' });

    await connection.insert().into('rn_book').values({ Id: 1, AuthorId: 1, Title: 'a' });
    await connection.insert().into('rn_book').values({ Id: 2, AuthorId: 2, Title: 'b' });
    await connection.insert().into('rn_book').values({ Id: 3, AuthorId: null, Title: 'c' });
    await connection.insert().into('rn_book').values({ Id: 4, AuthorId: 3, Title: 'd' });
    await connection.insert().into('rn_book').values({ Id: 5, AuthorId: 1, Title: 'e' });
  }

  public async down(_connection: OrmDriver): Promise<void> {}
}

@Connection('default')
@Model('rn_author')
export class RnAuthor extends ModelBase {
  @Primary()
  public Id: number;

  @Filterable(['eq', 'nlike', 'empty', 'nempty'])
  public Name: string;

  @HasMany('RnBook', { foreignKey: 'AuthorId', primaryKey: 'Id' })
  public Books: Relation<RnBook, RnAuthor>;
}

@Connection('default')
@Model('rn_book')
export class RnBook extends ModelBase {
  @Primary()
  public Id: number;

  public AuthorId: number;

  @Filterable(['eq'])
  public Title: string;

  @BelongsTo(RnAuthor, 'AuthorId')
  @Filterable(RnAuthor)
  public Author: SingleRelation<RnAuthor>;
}

const AUTHOR_BOOK_COLUMNS: IColumnFilter<unknown>[] = [{ column: 'Books.Title', operators: ['eq'] }];

async function bookIds(filters: IFilterEntry[], op?: FilterableLogicalOperators): Promise<number[]> {
  return idsOf(await RnBook.query().filter(filters, op));
}

function bookSql(filters: IFilterEntry[]): string {
  return (RnBook.query().filter(filters).toDB() as ICompilerOutput).expression ?? '';
}

// Book 3 has no author, book 2's author has a null name, book 4's an empty one.
describe('filter(): negation and emptiness on a relation column', function () {
  this.timeout(15000);

  before(async () => {
    await bootListFixture();
    installFilterStatics(RnAuthor);
    installFilterStatics(RnBook);
  });
  after(() => DI.clearCache());

  it('a negated group with a relation condition keeps the rows without a related row or with a null related column', async () => {
    const filters: IFilterEntry[] = [{ not: true, filters: [{ Column: 'Author.Name', Operator: 'eq', Value: 'acme' }] }];

    expect(bookSql(filters)).to.match(/NOT \( .*EXISTS/);
    expect(await bookIds(filters)).to.deep.equal([2, 3, 4]);
  });

  it('nlike on a relation column at the top level is a negated EXISTS and populates nothing', async () => {
    const filters: IFilterEntry[] = [{ Column: 'Author.Name', Operator: 'nlike', Value: 'cm' }];

    const sql = bookSql(filters);
    expect(sql).to.match(/NOT \( .*EXISTS/);
    expect(sql).to.not.contain('JOIN');
    expect(await bookIds(filters)).to.deep.equal([2, 3, 4]);
  });

  it('empty on a relation column matches a related row whose column is null or empty, and populates nothing', async () => {
    const filters: IFilterEntry[] = [{ Column: 'Author.Name', Operator: 'empty', Value: undefined }];

    const sql = bookSql(filters);
    expect(sql).to.contain('EXISTS');
    expect(sql).to.not.contain('JOIN');
    expect(await bookIds(filters)).to.deep.equal([2, 4]);
  });

  it('nempty on a relation column matches a related row whose column holds text', async () => {
    expect(await bookIds([{ Column: 'Author.Name', Operator: 'nempty', Value: undefined }])).to.deep.equal([1, 5]);
  });

  it('empty and nempty on a relation column work under or and inside a negated group', async () => {
    const orEmpty: IFilterEntry[] = [
      { Column: 'Title', Operator: 'eq', Value: 'c' },
      { Column: 'Author.Name', Operator: 'empty', Value: undefined },
    ];
    expect(await bookIds(orEmpty, FilterableLogicalOperators.Or)).to.deep.equal([2, 3, 4]);

    expect(await bookIds([{ not: true, filters: [{ Column: 'Author.Name', Operator: 'nempty', Value: undefined }] }])).to.deep.equal([2, 3, 4]);
  });

  it('each relation condition of a negated group is its own EXISTS: different related rows can meet them', async () => {
    const filters: IFilterEntry[] = [
      {
        not: true,
        filters: [
          { Column: 'Books.Title', Operator: 'eq', Value: 'a' },
          { Column: 'Books.Title', Operator: 'eq', Value: 'e' },
        ],
      },
    ];

    expect(idsOf(await RnAuthor.query().filter(filters, FilterableLogicalOperators.And, AUTHOR_BOOK_COLUMNS))).to.deep.equal([2, 3]);
  });
});
