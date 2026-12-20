import { Container, Inject, NewInstance } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import { QueryMethod } from '../../enums.js';
import { RawSchemaQueryCompiler, SchemaExistsCompiler, TablesInCompiler } from '../../interfaces.js';
import type { ICompilerOutput, IColumnDescriptor } from '../../interfaces.js';
import type { LiveForeignKey, LiveIndex } from '../../introspection.js';
import { CatalogReader } from '../../catalog-reader.js';
import type { OrmDriver } from '../../driver.js';
import type { SchemaTouch } from '../../schema-touches.js';
import type { ISchemaDrop } from '../../schema-operations.js';
import { RawQuery } from '../raw.js';
import { QueryBuilder } from '../base.js';
import { TableQueryBuilder, CloneTableQueryBuilder, AlterTableQueryBuilder, DropTableQueryBuilder, TableExistsQueryBuilder } from './table.js';
import { CreateViewQueryBuilder, DropViewQueryBuilder } from './view.js';
import { CreatePolicyQueryBuilder, DropPolicyQueryBuilder } from './policy.js';
import { RowSecurityQueryBuilder } from './row-security.js';
import { CreateDatabaseQueryBuilder, DropDatabaseQueryBuilder } from './database.js';
import { EventQueryBuilder, DropEventQueryBuilder } from './event.js';
import { SchemaExistsQueryBuilder, TablesInQueryBuilder } from './catalog.js';
import { CreateSchemaQueryBuilder, DropSchemaQueryBuilder, SchemaCommentQueryBuilder, schemaOperationsOf } from './schema-builders.js';

@NewInstance()
@Inject(Container)
export class SchemaQueryBuilder {
  constructor(protected container: Container, protected driver: OrmDriver) { }

  public createTable(name: string, callback: (table: TableQueryBuilder) => void) {
    const builder = new TableQueryBuilder(this.container, this.driver, name);
    callback.call(this, builder);

    return builder;
  }

  public cloneTable(callback: (clone: CloneTableQueryBuilder) => void) {
    const builder = new CloneTableQueryBuilder(this.container, this.driver);
    callback(builder);
    return builder;
  }

  public alterTable(name: string, callback: (table: AlterTableQueryBuilder) => void) {
    const builder = new AlterTableQueryBuilder(this.container, this.driver, name);
    callback.call(this, builder);
    return builder;
  }

  public dropTable(name: string, schema?: string) {
    return new DropTableQueryBuilder(this.container, this.driver, name, schema);
  }

  public createView(name: string, callback: (view: CreateViewQueryBuilder) => void) {
    const builder = new CreateViewQueryBuilder(this.container, this.driver, name);
    callback.call(this, builder);

    return builder;
  }

  public dropView(name: string, schema?: string) {
    return new DropViewQueryBuilder(this.container, this.driver, name, schema);
  }

  public createPolicy(name: string, table: string, callback: (policy: CreatePolicyQueryBuilder) => void) {
    const builder = new CreatePolicyQueryBuilder(this.container, this.driver, name, table);
    callback.call(this, builder);

    return builder;
  }

  public dropPolicy(name: string, table: string) {
    return new DropPolicyQueryBuilder(this.container, this.driver, name, table);
  }

  public rowSecurity(table: string) {
    return new RowSecurityQueryBuilder(this.container, this.driver, table);
  }

  /**
   * Creates database eg.
   *
   * CREATE DATABASE IF NOT EXISTS `db` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
   *
   * @param name - database name
   * @param callback - optional callback, options can also be set fluently on returned builder
   */
  public createDatabase(name: string, callback?: (database: CreateDatabaseQueryBuilder) => void) {
    const builder = new CreateDatabaseQueryBuilder(this.container, this.driver, name);

    if (callback) {
      callback.call(this, builder);
    }

    return builder;
  }

  /**
   * Drops whole database with all its content.
   *
   * @param name - database name
   */
  public dropDatabase(name: string) {
    return new DropDatabaseQueryBuilder(this.container, this.driver, name);
  }

  public async tableExists(name: string, schema?: string) {
    const query = new TableExistsQueryBuilder(this.container, this.driver, name);

    if (schema) {
      query.database(schema);
    }

    const exists = await query;
    return exists !== null && exists.length === 1;
  }

  /** The table's columns, or null when it does not exist (the declared type stays non-null). */
  public async tableInfo(name: string, schema?: string): Promise<IColumnDescriptor[]> {
    return await this.catalog().tableInfo(name, schema);
  }

  /** The table's indexes, primary key included, sorted by name. Refused where `supportedFeatures().tableIndexes` is not true. */
  public async tableIndexes(name: string, schema?: string): Promise<LiveIndex[]> {
    return await this.catalog().tableIndexes(name, schema);
  }

  /** The table's foreign keys, one entry per column. Refused where `supportedFeatures().tableForeignKeys` is not true. */
  public async tableForeignKeys(name: string, schema?: string): Promise<LiveForeignKey[]> {
    return await this.catalog().tableForeignKeys(name, schema);
  }

  /** Whether the connection that runs migrations enforces foreign keys. Refused where `supportedFeatures().foreignKeyEnforcement` is not true. */
  public async foreignKeysEnforced(): Promise<boolean> {
    return await this.catalog().foreignKeysEnforced();
  }

  /** Whether the schema exists on this connection; on MySQL a schema is a database, on SQLite an attached database. */
  public async schemaExists(name: string): Promise<boolean> {
    if (!this.container.hasRegistered(SchemaExistsCompiler)) {
      throw new NotSupported(`driver ${this.driver.constructor.name} cannot tell whether a schema exists`);
    }

    const rows: unknown = await new SchemaExistsQueryBuilder(this.container, this.driver, name);
    return Array.isArray(rows) && rows.length > 0;
  }

  /** Names of the tables and views in the schema, read in one statement; the connection's default schema when none is given. Empty when the schema does not exist. */
  public async tablesIn(name?: string): Promise<ReadonlySet<string>> {
    if (!this.container.hasRegistered(TablesInCompiler)) {
      throw new NotSupported(`driver ${this.driver.constructor.name} cannot list the tables of a schema`);
    }

    const rows: unknown = await new TablesInQueryBuilder(this.container, this.driver, name);
    return new Set(Array.isArray(rows) ? rows.flatMap((row: { name?: unknown } | null) => (typeof row?.name === 'string' ? [row.name] : [])) : []);
  }

  /** The comment of the schema; null: it has none; undefined: it does not exist. */
  public async schemaComment(name: string): Promise<string | null | undefined> {
    return await new SchemaCommentQueryBuilder(this.container, this.driver, name);
  }

  // `unknown`, not `void`: `(s) => s.comment(text)` returns the builder, a thenable, which a void callback must not return.
  public createSchema(name: string, callback?: (schema: CreateSchemaQueryBuilder) => unknown): CreateSchemaQueryBuilder {
    const builder = new CreateSchemaQueryBuilder(this.container, this.driver, name);
    callback?.call(this, builder);

    return builder;
  }

  public dropSchema(name: string, drop: ISchemaDrop): DropSchemaQueryBuilder {
    return new DropSchemaQueryBuilder(this.container, this.driver, name, drop);
  }

  /** The statement that gives the schema `comment`, for an operator to run by hand. */
  public schemaCommentStatement(name: string, comment: string): string {
    return schemaOperationsOf(this.container, this.driver).commentStatement(name, comment);
  }

  /** Why the name cannot be a schema of its own on this database (a system schema, or a name it cannot take); undefined when it can. */
  public schemaNameRefusal(name: string): string | undefined {
    return schemaOperationsOf(this.container, this.driver).nameRefusal(name);
  }

  public createEvent(name: string, callback: (event: EventQueryBuilder) => void) {
    const builder = new EventQueryBuilder(this.container, this.driver, name);
    callback.call(this, builder);

    return builder;
  }

  public dropEvent(name: string) {
    return new DropEventQueryBuilder(this.container, this.driver, name);
  }

  /**
   * Executes raw SQL statement on the database.
   * Use this for custom DDL operations or database-specific commands.
   *
   * @param query - raw query string or RawQuery instance
   * @param bindings - optional binding parameters
   */
  public raw(query: string | RawQuery, bindings?: any[]) {
    if (query instanceof RawQuery) {
      return new RawSchemaQueryBuilder(this.container, this.driver, query.Query, query.Bindings);
    }
    return new RawSchemaQueryBuilder(this.container, this.driver, query, bindings);
  }

  // No query builder per read: catalog reads bypass the query middlewares, as the driver's readers did (Orm boot reads
  // every model's table; write capture reads indexes from inside an upsert's middleware chain).
  private catalog(): CatalogReader {
    return this.container.resolve<CatalogReader>(CatalogReader, [this.driver]);
  }
}

/**
 * Query builder for executing raw SQL statements within schema context.
 * Useful for custom DDL operations, database-specific commands, or
 * any SQL that doesn't fit into the standard schema methods.
 */
@NewInstance()
@Inject(Container)
export class RawSchemaQueryBuilder extends QueryBuilder {
  protected get queryMethod(): QueryMethod {
    return QueryMethod.SCHEMA;
  }

  public Query: string;
  public Bindings: any[];

  constructor(protected container: Container, protected driver: OrmDriver, query: string, bindings?: any[]) {
    super(container, driver);
    this.Query = query;
    this.Bindings = bindings || [];
  }

  protected schemaTouches(): SchemaTouch {
    return 'all';
  }

  public toDB(): ICompilerOutput {
    return this._container.resolve<RawSchemaQueryCompiler>(RawSchemaQueryCompiler, [this]).compile();
  }
}
