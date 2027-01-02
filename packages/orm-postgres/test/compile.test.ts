/* eslint-disable @typescript-eslint/no-floating-promises */
import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';

// Registers the concrete logger. Without it every `@Logger` field resolves the abstract
// `Log` from log-common and the first `Log.trace()` in Orm.resolve() throws.
import '@spinajs/log';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { NotSupported } from '@spinajs/exceptions';
import { SelectQueryBuilder, InsertQueryBuilder, SchemaQueryBuilder, TableQueryBuilder, Orm, ICompilerOutput, Wrapper, NumberWrapper, SortOrder, SessionSettingsQueryBuilder } from '@spinajs/orm';

import { ConnectionConf, FakePostgresDriver } from './fixture.js';
import { ExistsItem } from './models/exists.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

function db() {
  return DI.get(Orm);
}

function connection() {
  return db()!.Connections.get('postgres')!;
}

function sqb() {
  return connection().Container.resolve(SelectQueryBuilder, [connection()]);
}

function iqb() {
  return connection().Container.resolve(InsertQueryBuilder, [connection()]);
}

function schqb() {
  return connection().Container.resolve(SchemaQueryBuilder, [connection()]);
}

/** Whitespace-normalized expression, so assertions read the SQL, not the join seams. */
function sql(output: ICompilerOutput) {
  return (output.expression as string).replace(/\s+/g, ' ').trim();
}

/**
 * The SQL this dialect actually drafts, compared clause by clause against what the shared
 * (MySQL-flavoured) orm-sql layer would have produced — every difference asserted here is
 * one the shared compiler gets wrong for postgres.
 */
describe('postgres SQL compilation', function () {
  this.timeout(15000);

  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(FakePostgresDriver).as('postgres');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  describe('session settings', () => {
    it('sets each one transaction-locally, names and values bound', () => {
      const result = connection().Container.resolve(SessionSettingsQueryBuilder, [connection(), { 'spina.a': '1', 'spina.b': "x'y" }]).toDB();

      expect(result.expression).to.equal('SELECT set_config(?, ?, true), set_config(?, ?, true)');
      expect(result.bindings).to.deep.equal(['spina.a', '1', 'spina.b', "x'y"]);
    });
  });

  describe('select', () => {
    it('quotes identifiers with double quotes', () => {
      const result = sqb().select('*').from('users').where('id', 1).toDB();

      expect(result.expression).to.equal('SELECT * FROM "users" WHERE "id" = ?');
      expect(result.bindings).to.deep.equal([1]);
    });

    it('emits LIMIT and OFFSET as separate bound clauses', () => {
      const result = sqb().select('*').from('users').take(10).skip(20).toDB();

      expect(result.expression).to.equal('SELECT * FROM "users" LIMIT ? OFFSET ?');
      expect(result.bindings).to.deep.equal([10, 20]);
    });

    it('emits a bare OFFSET - not the MySQL max-bigint LIMIT workaround postgres rejects', () => {
      const result = sqb().select('*').from('users').skip(20).toDB();

      expect(result.expression).to.equal('SELECT * FROM "users" OFFSET ?');
      expect(result.bindings).to.deep.equal([20]);
    });
  });

  describe('identifier quoting in joins', () => {
    it('quotes the FROM table, the join tables and the ON keys with double quotes', () => {
      const connection = db()!.Connections.get('postgres')!;
      const qb = connection.Container.resolve<SelectQueryBuilder>(SelectQueryBuilder, [connection]).select('*').from('users');
      const result = qb.leftJoin({ joinTable: 'adresses', joinTableAlias: 'adresses', joinTableForeignKey: 'addressId', sourceTablePrimaryKey: 'id', joinTableDriver: qb.Driver }).orderBy('name').toDB();

      expect(sql(result)).to.equal('SELECT "$users$".* FROM "users" as "$users$" LEFT JOIN "adresses" as "adresses" ON "$users$"."id" = "adresses"."addressId" ORDER BY "name" ASC');
    });

    it('leaves a joined table unqualified without a schema, whatever the database', () => {
      const connection = db()!.Connections.get('postgres')!;
      const database = connection.Options.Database;
      connection.Options.Database = 'archive';
      const qb = connection.Container.resolve<SelectQueryBuilder>(SelectQueryBuilder, [connection]).select('*').from('users');
      const result = qb.leftJoin({ joinTable: 'adresses', joinTableAlias: 'adresses', joinTableForeignKey: 'addressId', sourceTablePrimaryKey: 'id', joinTableDriver: qb.Driver }).toDB();
      connection.Options.Database = database;

      expect(sql(result)).to.equal('SELECT "$users$".* FROM "users" as "$users$" LEFT JOIN "adresses" as "adresses" ON "$users$"."id" = "adresses"."addressId"');
    });

    it('qualifies the join table with the configured schema, not the database', () => {
      const connection = db()!.Connections.get('postgres')!;
      const options = connection.Options.Options;
      connection.Options.Options = { Schema: 'app' };
      const qb = connection.Container.resolve<SelectQueryBuilder>(SelectQueryBuilder, [connection]).select('*').from('users');
      const result = qb.leftJoin({ joinTable: 'adresses', joinTableAlias: 'adresses', joinTableForeignKey: 'addressId', sourceTablePrimaryKey: 'id', joinTableDriver: qb.Driver }).clone().toDB();
      connection.Options.Options = options;

      expect(sql(result)).to.equal('SELECT "$users$".* FROM "users" as "$users$" LEFT JOIN "app"."adresses" as "adresses" ON "$users$"."id" = "adresses"."addressId"');
    });
  });

  describe('wrappers', () => {
    it('casts Wrapper.DateTime() to TIMESTAMP - postgres has no DATETIME()', () => {
      const result = sqb().select('*').from('roles').where(Wrapper.DateTime('CreatedAt'), '<', 'abc').toDB();

      expect(result.expression).to.equal('SELECT * FROM "roles" WHERE CAST("CreatedAt" AS TIMESTAMP) < ?');
      expect(result.bindings).to.deep.equal(['abc']);
    });

    it('sorts through a wrapper, qualified by the table alias', () => {
      const result = sqb().select('*').from('roles', 'r').order({ column: 'Name', order: SortOrder.DESC, wrapper: NumberWrapper, tableAlias: 'r' }).toDB();

      expect(result.expression).to.match(/ORDER BY CASE WHEN "r"\."Name" ~ '[^']+' THEN CAST\("r"\."Name" AS NUMERIC\) END DESC$/);
    });
  });

  it("qualifies a sort by the model's own column in a select with a join", () => {
    const result = ExistsItem.query().select('user_id').leftJoin('Owner').orderBy('user_id').toDB() as ICompilerOutput;

    expect(sql(result)).to.match(/ ORDER BY "\$model\$"\."user_id" ASC$/);
  });

  describe('recursive CTE', () => {
    it('quotes the CTE column list and the ON keys alike, so a mixed-case key resolves', () => {
      const result = sqb().withRecursive('Parent_Id', 'Id').from('roles').columns(['Id', 'Parent_Id']).toDB();

      expect(sql(result)).to.contain('recursive_cte("Id","Parent_Id")');
      expect(sql(result)).to.contain('ON "$recursive$"."Parent_Id" = "$recursive_cte$"."Id"');
    });

    it('writes no column list and selects the recursing table only when no column is selected', () => {
      const result = sqb().withRecursive('Parent_Id', 'Id').from('roles').where('Id', 1).toDB();

      expect(sql(result)).to.equal(
        'WITH RECURSIVE recursive_cte AS ( SELECT * FROM "roles" WHERE "Id" = ? UNION ALL SELECT "$recursive$".* FROM "roles" as "$recursive$" INNER JOIN "recursive_cte" as "$recursive_cte$" ON "$recursive$"."Parent_Id" = "$recursive_cte$"."Id" ) SELECT * FROM recursive_cte',
      );
    });

    it('refuses paging', () => {
      expect(() => sqb().withRecursive('Parent_Id', 'Id').from('roles').takeFirst().toDB()).to.throw(NotSupported, 'paging (take / skip / first / selectCount / paginate) is not supported on a recursive CTE query of roles');
    });

    it('refuses ordering', () => {
      connection().Options.Options = { ...connection().Options.Options, Schema: 'app' };

      expect(() => sqb().withRecursive('Parent_Id', 'Id').from('roles').orderBy('Id').toDB()).to.throw(NotSupported, 'ordering (orderBy / orderByDescending / order) is not supported on a recursive CTE query of roles: sort the rows in code');
    });

    it('refuses grouping', () => {
      connection().Options.Options = { ...connection().Options.Options, Schema: 'app' };

      expect(() => sqb().withRecursive('Parent_Id', 'Id').from('roles').columns(['Parent_Id']).groupBy('Parent_Id').toDB()).to.throw(NotSupported, 'aggregates and grouping (count / min / max / sum / avg / groupBy / having) are not supported on a recursive CTE query of roles: aggregate the rows in code');
    });

    it('refuses joins', () => {
      connection().Options.Options = { ...connection().Options.Options, Schema: 'app' };
      const query = sqb().withRecursive('Parent_Id', 'Id').from('roles');

      expect(() => query.leftJoin({ joinTable: 'tags', joinTableAlias: 't', joinTableForeignKey: 'role_id', sourceTablePrimaryKey: 'Id', joinTableDriver: query.Driver }).toDB()).to.throw(NotSupported, 'joins (innerJoin / leftJoin / rightJoin / fullOuterJoin / crossJoin / join, or a belongs-to populate) are not supported on a recursive CTE query of roles: load the joined rows with a query of their own');
    });

    it('never qualifies the CTE reference with the schema', () => {
      connection().Options.Options = { ...connection().Options.Options, Schema: 'app' };

      const result = sqb().withRecursive('Parent_Id', 'Id').from('roles').columns(['Id', 'Parent_Id']).where('Id', 1).toDB();

      expect(sql(result)).to.equal(
        'WITH RECURSIVE recursive_cte("Id","Parent_Id") AS ( SELECT "Id","Parent_Id" FROM "roles" WHERE "Id" = ? UNION ALL SELECT "$recursive$"."Id","$recursive$"."Parent_Id" FROM "roles" as "$recursive$" INNER JOIN "recursive_cte" as "$recursive_cte$" ON "$recursive$"."Parent_Id" = "$recursive_cte$"."Id" ) SELECT * FROM recursive_cte',
      );
    });
  });

  describe('whereExist correlation', () => {
    function compiled(query: { toDB(): unknown }) {
      return sql(query.toDB() as ICompilerOutput);
    }

    const byId = function (this: any) {
      this.where('id', '=', '42');
    };

    it('quotes a belongsTo correlation with double quotes', () => {
      const stmt = compiled(ExistsItem.select().whereExist('Owner', byId));

      expect(stmt).to.equal('SELECT * FROM "model" WHERE "user_id" IS NOT NULL AND EXISTS ( SELECT * FROM "account" as "account_exists" WHERE "account_exists"."id" = ? AND "account_exists"."id" = "model"."user_id" )');
    });

    it('quotes a belongsTo correlation against the outer alias', () => {
      const stmt = compiled(ExistsItem.select().setAlias('m').whereNotExists('Owner', byId));

      expect(stmt).to.contain('NOT EXISTS (');
      expect(stmt).to.contain('"account_exists"."id" = "m"."user_id"');
      expect(stmt).to.not.contain('`');
    });

    it('quotes a hasMany correlation with double quotes', () => {
      const stmt = compiled(ExistsItem.select().whereExist('Notes', byId));

      expect(stmt).to.equal('SELECT * FROM "model" WHERE EXISTS ( SELECT * FROM "note" as "note_exists" WHERE "note_exists"."id" = ? AND "note_exists"."item_id" = "model"."id" )');
    });

    it('quotes a hasMany correlation for whereNotExists', () => {
      const stmt = compiled(ExistsItem.select().whereNotExists('Notes'));

      expect(stmt).to.equal('SELECT * FROM "model" WHERE NOT EXISTS ( SELECT * FROM "note" as "note_exists" WHERE "note_exists"."item_id" = "model"."id" )');
    });

    it('quotes a many-to-many correlation through the junction table', () => {
      const stmt = compiled(ExistsItem.select().whereExist('Tags'));

      expect(stmt).to.equal('SELECT * FROM "model" WHERE EXISTS ( SELECT * FROM "item_tag" as "item_tag_exists" WHERE "item_tag_exists"."item_id" = "model"."id" )');
    });

    it('quotes a many-to-many correlation for whereNotExists with a callback', () => {
      const stmt = compiled(ExistsItem.select().setAlias('m').whereNotExists('Tags', byId));

      expect(stmt).to.contain('NOT EXISTS (');
      expect(stmt).to.contain('WHERE "item_tag_exists"."item_id" = "m"."id"');
      expect(stmt).to.not.contain('`');
    });

    it('keeps the quoting on a clone', () => {
      const query = ExistsItem.select().whereExist('Owner', byId);

      const clone = compiled(query.clone());

      expect(clone).to.equal(compiled(query));
      expect(clone).to.contain('"account_exists"');
      expect(clone).to.not.contain('`');
    });
  });

  describe('insert', () => {
    it('compiles a plain insert', () => {
      const result = iqb().into('users').values({ id: 1, active: true, email: 'spine@spine.pl' }).toDB();

      expect(result.expression).to.equal('INSERT INTO "users" ("id","active","email") VALUES (?,?,?)');
      expect(result.bindings).to.be.an('array').that.includes.members([1, 'spine@spine.pl']);
    });

    it('refuses the schema argument of into() like database(): postgres does not qualify a table', () => {
      expect(() => iqb().into('users', 'archive').values({ id: 1 }).toDB()).to.throw(NotSupported, ".database('archive')");
    });

    it('refuses insert-or-replace, also next to an upsert clause', () => {
      const insert = () => iqb().into('users').values({ id: 1, email: 'a@b.c' }).orReplace();

      expect(() => insert().toDB()).to.throw(NotSupported, 'insert into users with orReplace()');
      expect(() => {
        const query = insert();
        query.onDuplicate('id').update(['email']);
        query.toDB();
      }).to.throw(NotSupported, 'insert into users with orReplace()');
    });

    it('spells insert-or-ignore as ON CONFLICT DO NOTHING, not INSERT IGNORE', () => {
      const result = iqb().into('users').values({ id: 1, email: 'spine@spine.pl' }).orIgnore().toDB();

      expect(result.expression).to.equal('INSERT INTO "users" ("id","email") VALUES (?,?) ON CONFLICT DO NOTHING');
    });

    it('spells upsert as ON CONFLICT DO UPDATE with EXCLUDED references, no re-bound values', () => {
      const result = iqb()
        .into('users')
        .values([
          { id: 1, email: 'a@spine.pl' },
          { id: 2, email: 'b@spine.pl' },
        ])
        .onDuplicate('id')
        .update(['email'])
        .toDB() as ICompilerOutput;

      expect(result.expression).to.equal('INSERT INTO "users" ("id","email") VALUES (?,?),(?,?) ON CONFLICT ("id") DO UPDATE SET "email" = EXCLUDED."email" RETURNING *');
      // only the 4 inserted values - EXCLUDED needs no bindings, so no row-0 values leak
      expect(result.bindings).to.be.an('array').that.has.lengthOf(4);
    });

    it('spells an upsert with an empty update list as DO NOTHING on its own conflict target', () => {
      const query = iqb().into('users').values({ id: 1, email: 'a@spine.pl' });
      query.onDuplicate('id').update([]);
      const result = query.toDB();

      expect(result.expression).to.equal('INSERT INTO "users" ("id","email") VALUES (?,?) ON CONFLICT ("id") DO NOTHING RETURNING *');
      expect(result.bindings).to.deep.equal([1, 'a@spine.pl']);
    });
  });

  describe('table DDL', () => {
    function createTable(cb: (table: TableQueryBuilder) => void) {
      const result = schqb().createTable('users', cb).toDB() as unknown as ICompilerOutput[];
      return sql(result[0]);
    }

    it('renders an auto increment key as IDENTITY, not AUTO_INCREMENT', () => {
      const stmt = createTable((table) => {
        table.int('Id').notNull().primaryKey().autoIncrement();
        table.string('Name').notNull();
      });

      expect(stmt).to.equal('CREATE TABLE "users" ("Id" INTEGER GENERATED BY DEFAULT AS IDENTITY NOT NULL,"Name" VARCHAR(255) NOT NULL ,PRIMARY KEY ("Id") )'.replace(/\s+/g, ' ').trim());
    });

    it('maps MySQL type names to their postgres equivalents', () => {
      const stmt = createTable((table) => {
        table.dateTime('CreatedAt');
        table.timestamp('Seen');
        table.double('Ratio');
        table.json('Payload');
        table.binary('Blob', 255);
        table.tinyint('Small');
      });

      expect(stmt).to.contain('"CreatedAt" TIMESTAMPTZ(3)');
      expect(stmt).to.contain('"Seen" TIMESTAMPTZ(3)');
      expect(stmt).to.contain('"Ratio" DOUBLE PRECISION');
      expect(stmt).to.contain('"Payload" JSONB');
      expect(stmt).to.contain('"Blob" BYTEA');
      expect(stmt).to.contain('"Small" SMALLINT');
    });

    it('renders a datetime as TIMESTAMPTZ(3), defaulting to CURRENT_TIMESTAMP', () => {
      const stmt = createTable((table) => {
        table.dateTime('CreatedAt').notNull().default().dateTime();
        table.timestamp('SeenAt');
      });

      expect(stmt).to.contain('"CreatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP');
      expect(stmt).to.contain('"SeenAt" TIMESTAMPTZ(3)');
    });

    it('renders an enum as TEXT with a CHECK constraint over its members', () => {
      const stmt = createTable((table) => {
        table.enum('Status', ['created', 'done']).notNull();
      });

      expect(stmt).to.contain(`"Status" TEXT NOT NULL CHECK ("Status" IN ('created','done'))`);
    });

    it('drops UNSIGNED and CHARACTER SET, which have no postgres spelling', () => {
      const stmt = createTable((table) => {
        table.int('foo').unsigned();
        table.string('bar').charset('utf8');
      });

      expect(stmt).to.not.contain('UNSIGNED');
      expect(stmt).to.not.contain('CHARACTER SET');
    });

    it('renders a numeric boolean default as FALSE or TRUE', () => {
      const stmt = createTable((table) => {
        table.boolean('IsActive').notNull().default().value(0);
        table.boolean('IsVisible').default().value(1);
      });

      expect(stmt).to.contain('"IsActive" BOOLEAN NOT NULL DEFAULT FALSE');
      expect(stmt).to.contain('"IsVisible" BOOLEAN DEFAULT TRUE');
    });

    it('keeps a numeric default on a non-boolean column', () => {
      const stmt = createTable((table) => {
        table.int('Count').default().value(0);
      });

      expect(stmt).to.contain('"Count" INTEGER DEFAULT 0');
    });

    it('refuses an identity on a non-integer column', () => {
      expect(() =>
        createTable((table) => {
          table.string('foo').autoIncrement();
        }),
      ).to.throw(/identity requires an integer type/);
    });
  });

  describe('alter table', () => {
    it('adds a column with ADD COLUMN and no AFTER placement', () => {
      const result = schqb()
        .alterTable('test', (table) => {
          table.int('Id2');
        })
        .toDB();

      expect(result[0].expression).to.equal('ALTER TABLE "test" ADD COLUMN "Id2" INTEGER');
    });

    it('quotes a dropped column, so a mixed-case name is not folded', () => {
      const result = schqb()
        .alterTable('test', (table) => {
          table.dropColumn('Gone');
        })
        .toDB();

      expect(result[0].expression).to.equal('ALTER TABLE "test" DROP COLUMN "Gone"');
    });

    it('spells MODIFY as ALTER COLUMN actions, restating NOT NULL and dropping an omitted default', () => {
      const result = schqb()
        .alterTable('test', (table) => {
          table.string('Id2', 128).notNull().modify();
        })
        .toDB();

      expect(result[0].expression).to.equal('ALTER TABLE "test" ALTER COLUMN "Id2" TYPE VARCHAR(128) USING "Id2"::VARCHAR(128), ALTER COLUMN "Id2" SET NOT NULL, ALTER COLUMN "Id2" DROP DEFAULT');
    });

    it('sets a numeric boolean default as FALSE or TRUE', () => {
      const result = schqb()
        .alterTable('test', (table) => {
          table.boolean('IsActive').modify().notNull().default().value(1);
        })
        .toDB();

      expect(result[0].expression).to.contain('ALTER COLUMN "IsActive" SET DEFAULT TRUE');
    });

    it('renames a column with the standard RENAME COLUMN', () => {
      const result = schqb()
        .alterTable('test', (table) => {
          table.int('OldName').rename('NewName');
        })
        .toDB();

      expect(result[0].expression).to.equal('ALTER TABLE "test" RENAME COLUMN "OldName" TO "NewName"');
    });
  });

  describe('database DDL', () => {
    it('compiles CREATE DATABASE with ENCODING instead of CHARACTER SET', () => {
      const result = schqb().createDatabase('appdb').charset('UTF8').toDB();

      expect(result.expression).to.equal(`CREATE DATABASE "appdb" ENCODING 'UTF8'`);
    });

    it('refuses IF NOT EXISTS - postgres has no such clause', () => {
      expect(() => schqb().createDatabase('appdb').ifNotExists().toDB()).to.throw(NotSupported);
    });

    it('compiles DROP DATABASE IF EXISTS', () => {
      const result = schqb().dropDatabase('appdb').ifExists().toDB();

      expect(result.expression).to.equal('DROP DATABASE IF EXISTS "appdb"');
    });
  });

  describe('schema probes', () => {
    it('checks table existence against information_schema with current_schema()', async () => {
      const driver = connection() as FakePostgresDriver;
      driver.executed.length = 0;

      await schqb().tableExists('users');

      expect(driver.executed[0].stmt).to.contain('information_schema.tables');
      expect(driver.executed[0].stmt).to.contain('current_schema()');
      expect(driver.executed[0].params).to.deep.equal(['users']);
    });
  });

  describe('recursive CTE column list', () => {
    beforeEach(() => {
      connection().Options.Options = { ...connection().Options.Options, Schema: 'app' };
    });

    const recursive = () => sqb().withRecursive('Parent_Id', 'Id').from('roles').columns(['Id', 'Parent_Id']).where('Id', 1);

    it('names an aliased column by its alias', () => {
      const result = recursive().select('Name', 'nm').toDB();

      expect(sql(result)).to.equal(
        'WITH RECURSIVE recursive_cte("Id","Parent_Id","nm") AS ( SELECT "Id","Parent_Id","Name" as "nm" FROM "roles" WHERE "Id" = ? UNION ALL SELECT "$recursive$"."Id","$recursive$"."Parent_Id","$recursive$"."Name" as "nm" FROM "roles" as "$recursive$" INNER JOIN "recursive_cte" as "$recursive_cte$" ON "$recursive$"."Parent_Id" = "$recursive_cte$"."Id" ) SELECT * FROM recursive_cte',
      );
    });

    it('names a selectCondition() column by its alias', () => {
      const result = recursive()
        .selectCondition('isRoot', function () {
          this.whereNull('Parent_Id');
        })
        .toDB();

      expect(sql(result)).to.contain('WITH RECURSIVE recursive_cte("Id","Parent_Id","isRoot") AS ( SELECT "Id","Parent_Id",CASE WHEN "Parent_Id" IS NULL THEN 1 ELSE 0 END AS "isRoot" FROM "roles"');
    });
  });
});
