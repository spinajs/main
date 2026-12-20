/* eslint-disable prettier/prettier */
import { ITransactionContext, ITransactionOptions, ValueConverter, DatetimeValueConverter, QueryMiddleware, ServerResponseMapper, DbServerResponse } from './../src/interfaces.js';
import { join, normalize, resolve } from 'path';
import { CatalogReader, IColumnDescriptor, ColumnQueryCompiler, DropTableCompiler, TableExistsCompiler, SelectQueryCompiler, ICompilerOutput, DeleteQueryCompiler, InsertQueryCompiler, UpdateQueryCompiler, TableQueryCompiler, QueryBuilder, Builder, SelectQueryBuilder, DefaultValueBuilder, RawQuery, IMigrationRecord, MIGRATION_TABLE_NAME, SlowQueryMiddleware, InsertQueryBuilder, extractModelDescriptor, pkColumns } from '../src/index.js';
import { OrmDriver } from './../src/driver.js';
import { DbPropertyHydrator, NonDbPropertyHydrator, ModelHydrator, OneToOneRelationHydrator, OneToManyRelationHydrator, ModelInputHydrator, ColumnInputHydrator, RelationValueInputHydrator, OneToManyRelationInputHydrator, OneToOneRelationInputHydrator } from './../src/hydrators.js';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { Bootstrapper, DI, NewInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import type { TestAppOptions } from '@spinajs/testing';
import '@spinajs/log';
import * as sinon from 'sinon';
import _ from 'lodash';
import { renderTemplate } from '@spinajs/log-common';
import { ColumnStatement, JoinStatement } from '../src/statements.js';
import { FakeColumnStatement, FakeJoinStatement } from './fakeStatements.js';

/**
 * The message a spied Log call would print, for both the plain `(message)` and the `(fields, template)` form.
 */
export function logText(call: sinon.SinonSpyCall): string {
  const [first, second] = call.args;
  if (typeof first === 'string') {
    return first;
  }
  if (typeof second === 'string') {
    return first instanceof Error ? second : renderTemplate(second, first ?? {});
  }
  return String(first);
}

export function slowQueryMiddleware(): SlowQueryMiddleware {
  const found = DI.resolve(Array.ofType(QueryMiddleware)).find((m): m is SlowQueryMiddleware => m instanceof SlowQueryMiddleware);
  if (!found) throw new Error('SlowQueryMiddleware is not registered');
  return found;
}

export function mergeArrays(target: any, source: any) {
  if (_.isArray(target)) {
    return target.concat(source);
  }
}

export function dir(path: string) {
  return resolve(normalize(join(process.cwd(), 'test', path)));
}

// Table info mapping for test models
export const TEST_TABLE_INFO: Record<string, IColumnDescriptor[]> = {
  TestTable1: [
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: false,
      PrimaryKey: true,
      AutoIncrement: true,
      Name: 'Id',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
    {
      Type: 'VARCHAR',
      MaxLength: 255,
      Comment: '',
      DefaultValue: null,
      NativeType: 'VARCHAR',
      Unsigned: false,
      Nullable: true,
      PrimaryKey: false,
      AutoIncrement: false,
      Name: 'Bar',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: true,
      PrimaryKey: false,
      AutoIncrement: false,
      Name: 'OwnerId',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: true,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
    {
      // Owning side of RelationModel2.Many ( @HasMany(Model1, { foreignKey: 'RelId2' }) ).
      // The relation always named this column, but the mocked table info never listed it, so
      // every query the relation built referenced a column the model did not have.
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: true,
      PrimaryKey: false,
      AutoIncrement: false,
      Name: 'RelId2',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: true,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
  ],
  TestTable2: [
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: false,
      PrimaryKey: true,
      AutoIncrement: true,
      Name: 'Id',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
    {
      Type: 'VARCHAR',
      MaxLength: 255,
      Comment: '',
      DefaultValue: null,
      NativeType: 'VARCHAR',
      Unsigned: false,
      Nullable: true,
      PrimaryKey: false,
      AutoIncrement: false,
      Name: 'Bar',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
  ],
  TestTable3: [
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: false,
      PrimaryKey: true,
      AutoIncrement: true,
      Name: 'Id',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
    {
      Type: 'VARCHAR',
      MaxLength: 255,
      Comment: '',
      DefaultValue: null,
      NativeType: 'VARCHAR',
      Unsigned: false,
      Nullable: true,
      PrimaryKey: false,
      AutoIncrement: false,
      Name: 'Property3',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
  ],
  TestTable4: [
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: false,
      PrimaryKey: true,
      AutoIncrement: true,
      Name: 'Id',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
    {
      Type: 'VARCHAR',
      MaxLength: 255,
      Comment: '',
      DefaultValue: null,
      NativeType: 'VARCHAR',
      Unsigned: false,
      Nullable: true,
      PrimaryKey: false,
      AutoIncrement: false,
      Name: 'Property4',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
  ],
  TestTable5: [
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: false,
      PrimaryKey: true,
      AutoIncrement: true,
      Name: 'Id',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
  ],
  TestTable6: [
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: false,
      PrimaryKey: true,
      AutoIncrement: true,
      Name: 'Id',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: undefined,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
  ],
  TestTable7: [
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: false,
      PrimaryKey: true,
      AutoIncrement: true,
      Name: 'Id',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
    {
      Type: 'DATETIME',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'DATETIME',
      Unsigned: false,
      Nullable: true,
      PrimaryKey: false,
      AutoIncrement: false,
      Name: 'ArchivedAt',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
    {
      Type: 'VARCHAR',
      MaxLength: 255,
      Comment: '',
      DefaultValue: null,
      NativeType: 'VARCHAR',
      Unsigned: false,
      Nullable: true,
      PrimaryKey: false,
      AutoIncrement: false,
      Name: 'Bar',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
  ],
  JunctionTable: [
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: false,
      PrimaryKey: true,
      AutoIncrement: true,
      Name: 'Id',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: true,
      PrimaryKey: false,
      AutoIncrement: false,
      Name: 'Model4Id',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: true,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: true,
      PrimaryKey: false,
      AutoIncrement: false,
      Name: 'Model5Id',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: true,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
  ],
  TestTableRelation1: [
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: false,
      PrimaryKey: true,
      AutoIncrement: true,
      Name: 'Id',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
    {
      Type: 'VARCHAR',
      MaxLength: 255,
      Comment: '',
      DefaultValue: null,
      NativeType: 'VARCHAR',
      Unsigned: false,
      Nullable: true,
      PrimaryKey: false,
      AutoIncrement: false,
      Name: 'Property1',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
  ],
  TestTableRelation2: [
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: false,
      PrimaryKey: true,
      AutoIncrement: true,
      Name: 'Id',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
    {
      Type: 'VARCHAR',
      MaxLength: 255,
      Comment: '',
      DefaultValue: null,
      NativeType: 'VARCHAR',
      Unsigned: false,
      Nullable: true,
      PrimaryKey: false,
      AutoIncrement: false,
      Name: 'Property2',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: true,
      PrimaryKey: false,
      AutoIncrement: false,
      Name: 'RelId1',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: true,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
  ],
  RelationRecursive: [
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: false,
      PrimaryKey: true,
      AutoIncrement: true,
      Name: 'Id',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: true,
      PrimaryKey: false,
      AutoIncrement: false,
      Name: 'ParentId',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: true,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
  ],
  ModelNested1: [
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: false,
      PrimaryKey: true,
      AutoIncrement: true,
      Name: 'Id',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
  ],
  ModelNested2: [
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: false,
      PrimaryKey: true,
      AutoIncrement: true,
      Name: 'Id',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: true,
      PrimaryKey: false,
      AutoIncrement: false,
      Name: 'Nested1Id',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: true,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
  ],
  ModelNested3: [
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: false,
      PrimaryKey: true,
      AutoIncrement: true,
      Name: 'Id',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: true,
      PrimaryKey: false,
      AutoIncrement: false,
      Name: 'Nested2Id',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: true,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
  ],
  Discrimination: [
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: false,
      PrimaryKey: true,
      AutoIncrement: true,
      Name: 'Id',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
    {
      Type: 'VARCHAR',
      MaxLength: 255,
      Comment: '',
      DefaultValue: null,
      NativeType: 'VARCHAR',
      Unsigned: false,
      Nullable: true,
      PrimaryKey: false,
      AutoIncrement: false,
      Name: 'Type',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: true,
      PrimaryKey: false,
      AutoIncrement: false,
      Name: 'owner_id',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
  ],
  MetaTest: [
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: false,
      PrimaryKey: true,
      AutoIncrement: true,
      Name: 'Id',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
  ],
  users_metadata: [
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: false,
      PrimaryKey: true,
      AutoIncrement: true,
      Name: 'Id',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
    {
      Type: 'VARCHAR',
      MaxLength: 255,
      Comment: '',
      DefaultValue: null,
      NativeType: 'VARCHAR',
      Unsigned: false,
      Nullable: true,
      PrimaryKey: false,
      AutoIncrement: false,
      Name: 'Key',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
    {
      Type: 'TEXT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'TEXT',
      Unsigned: false,
      Nullable: true,
      PrimaryKey: false,
      AutoIncrement: false,
      Name: 'Value',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: true,
      PrimaryKey: false,
      AutoIncrement: false,
      Name: 'UserId',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: true,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
  ],
  QueryRelationModel: [
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: false,
      PrimaryKey: true,
      AutoIncrement: true,
      Name: 'Id',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
  ],
  ModelWithScope: [
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: false,
      PrimaryKey: true,
      AutoIncrement: true,
      Name: 'Id',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
  ],
  lowercase_owner: [
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: false,
      PrimaryKey: true,
      AutoIncrement: true,
      Name: 'id',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
  ],
  lowercase_metadata: [
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: false,
      PrimaryKey: true,
      AutoIncrement: true,
      Name: 'id',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
    {
      Type: 'VARCHAR',
      MaxLength: 255,
      Comment: '',
      DefaultValue: null,
      NativeType: 'VARCHAR',
      Unsigned: false,
      Nullable: false,
      PrimaryKey: false,
      AutoIncrement: false,
      Name: 'key',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
    {
      Type: 'TEXT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'TEXT',
      Unsigned: false,
      Nullable: true,
      PrimaryKey: false,
      AutoIncrement: false,
      Name: 'value',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
    {
      Type: 'INT',
      MaxLength: 0,
      Comment: '',
      DefaultValue: null,
      NativeType: 'INT',
      Unsigned: false,
      Nullable: true,
      PrimaryKey: false,
      AutoIncrement: false,
      Name: 'owner_id',
      Converter: null,
      Schema: 'sqlite',
      Unique: false,
      Uuid: false,
      Ignore: false,
      IsForeignKey: true,
      ForeignKeyDescription: null,
      Aggregate: false,
      Virtual: false,
    },
  ],
};

export class ConnectionConf extends FrameworkConfiguration {
  // The tests are written against no package config; the file sources would load every installed @spinajs package's.
  protected loadSources(): void {
    this.Sources = [];
  }

  public async resolve(): Promise<void> {
    await super.resolve();

    this.Config = {
      logger: {
        targets: [
          {
            name: 'Empty',
            type: 'BlackHoleTarget',
          },
        ],

        rules: [{ name: '*', level: 'trace', target: 'Empty' }],
      },
      db: {
        // relation.test.ts and model.test.ts stub tableInfo() for the tables they describe only.
        StrictTableCheck: false,
        // the fake drivers keep no tracking table, and the mock migrations every file can see stay registered for the
        // whole run; boot-guard.test.ts and migration.test.ts test the check with their own configurations
        MigrationCheck: 'off',
        Connections: [
          {
            Driver: 'sqlite',
            Filename: 'foo.sqlite',
            Name: 'sqlite',
          },
          {
            Driver: 'sqlite',
            Filename: 'sample.sqlite',
            Name: 'SampleConnection1',
          },
          {
            Driver: 'mysql',
            Database: 'foo',
            User: 'root',
            Password: 'root',
            Host: 'localhost',
            Port: 1234,
            Name: 'main_connection',
          },
        ],
      },
    };
  }
}

/** Answers `schema().tableInfo()` from the fake driver's own `tableInfo()`, which the tests stub on the prototype. */
@NewInstance()
export class FakeCatalogReader extends CatalogReader<OrmDriver & { tableInfo(name: string, schema?: string): Promise<IColumnDescriptor[]> }> {
  public tableInfo(name: string, schema?: string): Promise<IColumnDescriptor[]> {
    return this.driver.tableInfo(name, schema);
  }
}

export class FakeSqliteDriver extends OrmDriver {
  public supportedFeatures() {
    return {
      transactions: true,
      migrations: true,
      tableAlterColumn: true,
      columnComments: true,
      jsonColumn: true,
      upsert: true,
      events: false,
      insertReturning: false,
    };
  }

  public async execute(_builder : Builder<any>) : Promise<any[] | any> {
    // Call toDB() to trigger relation compilation (sets up middlewares)
    _builder.toDB();
    return this._execute_for_test(_builder);
  }

  /**
   * 
   * This method is used to stub query execution in tests, allowing to trigger relation compilation without executing actual queries. It is called by the overridden execute() method, which calls toDB() to set up relation middlewares before delegating to this method for test-specific behavior.
   * 
   * @param _builder 
   * @returns 
   */
  public async _execute_for_test(_builder : Builder<any>) : Promise<any[] | any> {
    
    _builder.toDB();
    return false;
  }

  public async ping(): Promise<boolean> {
    return true;
  }

  public async connect(): Promise<OrmDriver> {
    return this;
  }

  public async disconnect(): Promise<OrmDriver> {
    return this;
  }

  public async tableInfo(table: string, _schema?: string): Promise<IColumnDescriptor[]> {
    return TEST_TABLE_INFO[table] || [];
  }

  public resolve(): void {
    super.resolve();
    this.Container.register(FakeCatalogReader).as(CatalogReader);
  }

  protected async _begin(_options?: ITransactionOptions): Promise<ITransactionContext> {
    return { depth: 0 };
  }

  protected async _commit(_ctx: ITransactionContext): Promise<void> {
    // no-op, this fake never talks to a database
  }

  protected async _rollback(_ctx: ITransactionContext): Promise<void> {
    // no-op, this fake never talks to a database
  }

  protected async _savepoint(_ctx: ITransactionContext, _name: string): Promise<void> {
    // no-op, this fake never talks to a database
  }

  protected async _releaseSavepoint(_ctx: ITransactionContext, _name: string): Promise<void> {
    // no-op, this fake never talks to a database
  }

  protected async _rollbackToSavepoint(_ctx: ITransactionContext, _name: string): Promise<void> {
    // no-op, this fake never talks to a database
  }

  protected async _dispose(_ctx: ITransactionContext): Promise<void> {
    // no-op, this fake never acquires anything
  }
}

export class FakeMysqlDriver extends OrmDriver {
  public supportedFeatures() {
    return {
      transactions: true,
      migrations: true,
      tableAlterColumn: true,
      columnComments: true,
      jsonColumn: true,
      upsert: true,
      events: false,
      insertReturning: false,
    };
  }

  public async execute(_stmt: string | object, _params?: any[]): Promise<any[] | any> {
    return true;
  }

  public async ping(): Promise<boolean> {
    return true;
  }

  public async connect(): Promise<OrmDriver> {
    return this;
  }

  public async disconnect(): Promise<OrmDriver> {
    return this;
  }

  public async tableInfo(_table: string, _schema?: string): Promise<IColumnDescriptor[]> {
    return [];
  }

  public resolve(): void {
    super.resolve();
    this.Container.register(FakeCatalogReader).as(CatalogReader);
  }

  protected async _begin(_options?: ITransactionOptions): Promise<ITransactionContext> {
    return { depth: 0 };
  }

  protected async _commit(_ctx: ITransactionContext): Promise<void> {
    // no-op, this fake never talks to a database
  }

  protected async _rollback(_ctx: ITransactionContext): Promise<void> {
    // no-op, this fake never talks to a database
  }

  protected async _savepoint(_ctx: ITransactionContext, _name: string): Promise<void> {
    // no-op, this fake never talks to a database
  }

  protected async _releaseSavepoint(_ctx: ITransactionContext, _name: string): Promise<void> {
    // no-op, this fake never talks to a database
  }

  protected async _rollbackToSavepoint(_ctx: ITransactionContext, _name: string): Promise<void> {
    // no-op, this fake never talks to a database
  }

  protected async _dispose(_ctx: ITransactionContext): Promise<void> {
    // no-op, this fake never acquires anything
  }
}

export class FakeConverter extends ValueConverter {
  public toDB(val: any): any {
    return val;
  }

  public fromDB(val: any): any {
    return val;
  }
}

export class FakeSelectQueryCompiler extends SelectQueryCompiler {
  constructor(protected _builder: SelectQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    // Compile relations to set up middleware for relation hydration
    this._builder.Relations.forEach((r) => r.compile());
    
    return {
      expression: null,
      bindings: null,
    };
  }
}

export class FakeDropTableCompiler extends DropTableCompiler {
  public compile(): ICompilerOutput {
    return {
      expression: null,
      bindings: null,
    };
  }
}

export class FakeDeleteQueryCompiler extends DeleteQueryCompiler {
  public compile(): ICompilerOutput {
    return {
      expression: null,
      bindings: null,
    };
  }
}

export class FakeTableExistsCompiler extends TableExistsCompiler {
  public compile(): ICompilerOutput {
    return {
      expression: null,
      bindings: null,
    };
  }
}

export class FakeInsertQueryCompiler extends InsertQueryCompiler {
  // @ts-ignore
  constructor(private _builder: QueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    return {
      expression: null,
      bindings: null,
    };
  }
}

export class FakeUpdateQueryCompiler extends UpdateQueryCompiler {
  // @ts-ignore
  constructor(private _builder: QueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    return {
      expression: null,
      bindings: null,
    };
  }
}

export class FakeTableQueryCompiler extends TableQueryCompiler {
  // @ts-ignore
  constructor(private _builder: QueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    return {
      expression: null,
      bindings: null,
    };
  }
}

export class FakeColumnQueryCompiler extends ColumnQueryCompiler {
  // @ts-ignore
  constructor(private _builder: QueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    return {
      expression: null,
      bindings: null,
    };
  }
}

/**
 * `ColumnQueryBuilder.default()` resolves DefaultValueBuilder from the container, and the
 * concrete implementation ships with the dialect packages ( orm-sql, orm-sqlite ... ) - the
 * abstract one here would resolve to itself and blow up on the first `value()` call. Register
 * this as DefaultValueBuilder in any orm test that builds a column with a default.
 */
export class FakeDefaultValueBuilder<T> extends DefaultValueBuilder<T> {
  constructor(protected Owner: T) {
    super();
  }

  public date(): T {
    this.Query = RawQuery.create('(CURRENT_DATE())');
    return this.Owner;
  }

  public dateTime(): T {
    this.Query = RawQuery.create('CURRENT_TIMESTAMP');
    return this.Owner;
  }

  public value(val: string | number): T {
    this.Value = val;
    return this.Owner;
  }

  public raw(query: RawQuery): T {
    this.Query = query;
    return this.Owner;
  }
}

/** The fake drivers, compilers and hydrators every orm suite registers. */
export function registerFakes(c: IContainer): void {
  c.register(FakeSqliteDriver).as('sqlite');
  c.register(FakeMysqlDriver).as('mysql');
  c.register(FakeSelectQueryCompiler).as(SelectQueryCompiler);
  c.register(FakeDeleteQueryCompiler).as(DeleteQueryCompiler);
  c.register(FakeUpdateQueryCompiler).as(UpdateQueryCompiler);
  c.register(FakeInsertQueryCompiler).as(InsertQueryCompiler);
  c.register(FakeTableQueryCompiler).as(TableQueryCompiler);
  c.register(DbPropertyHydrator).as(ModelHydrator);
  c.register(NonDbPropertyHydrator).as(ModelHydrator);
  c.register(ColumnInputHydrator).as(ModelInputHydrator);
  c.register(RelationValueInputHydrator).as(ModelInputHydrator);
  c.register(FakeConverter).as(DatetimeValueConverter);
  c.register(FakeColumnStatement).as(ColumnStatement);
  c.register(FakeJoinStatement).as(JoinStatement);
}

/** The relation hydrators on top of `registerFakes`, for suites that populate or save relations. */
export function registerRelationHydrators(c: IContainer): void {
  c.register(OneToOneRelationHydrator).as(ModelHydrator);
  c.register(OneToManyRelationHydrator).as(ModelHydrator);
  c.register(OneToManyRelationInputHydrator).as(ModelInputHydrator);
  c.register(OneToOneRelationInputHydrator).as(ModelInputHydrator);
}

/** The compilers and builders the migration suites reach for on top of `registerFakes`. */
export function registerMigrationFakes(c: IContainer): void {
  c.register(FakeColumnQueryCompiler).as(ColumnQueryCompiler);
  c.register(FakeTableExistsCompiler).as(TableExistsCompiler);
  // dialect packages own the concrete DefaultValueBuilder; without one, `default()` resolves
  // the abstract class and dies on `value()`
  c.register(FakeDefaultValueBuilder).as(DefaultValueBuilder);
}

/** One orm app per test: ConnectionConf, the fakes, every Bootstrapper. Use with `useTestApp(() => ormApp())`. */
export function ormApp(options: Omit<TestAppOptions, 'config'> = {}): TestAppOptions {
  return {
    configuration: ConnectionConf,
    ...options,
    register: async (c) => {
      registerFakes(c);
      await options.register?.(c);
    },
  };
}

export async function bootstrapAll() {
  const bootstrappers = await DI.resolve(Array.ofType(Bootstrapper));
  for (const b of bootstrappers) await b.bootstrap();
}

/**
 * Resolves a driver exactly like Orm does - by the connection's `Driver` token, with that
 * connection's options straight out of the configuration.
 */
export async function makeDriver(connection = 'sqlite'): Promise<FakeSqliteDriver> {
  const conf = await DI.resolve(Configuration);
  const opts = conf.get<any[]>('db.Connections').find((c: any) => c.Name === connection);

  if (!opts) {
    throw new Error(`there is no connection named ${connection} in the test configuration`);
  }

  return (await DI.resolve<OrmDriver>(opts.Driver as string, [opts])) as FakeSqliteDriver;
}

/**
 * Stubs driver execution so a select on the migration tracking table answers with `rows` and
 * every other statement ( tableExists probes, DDL, inserts, updates ) reports success. The
 * returned stub carries the executed builders, which is what the assertions read.
 */
export function stubDb(rows: IMigrationRecord[]) {
  return sinon.stub(FakeSqliteDriver.prototype, 'execute').callsFake(async (b: any) => {
    if (b instanceof SelectQueryBuilder && b.Table === MIGRATION_TABLE_NAME) {
      return rows;
    }
    // nobody holds the migration lock. Stated rather than left to the catch-all below, because
    // `status()` reads this table to tell an abandoned row from one a live run legitimately holds
    // open - and a `{ 1: 1 }` there would be read as a lock row with an unreadable AcquiredAt
    if (b instanceof SelectQueryBuilder && b.Table === `${MIGRATION_TABLE_NAME}_lock`) {
      return [];
    }
    // one row back = tableExists true, and a harmless result for everything else
    return [{ 1: 1 }];
  });
}

export class FakeServerResponseMapper extends ServerResponseMapper {
  public read(response: any, _pkNames?: string[]): DbServerResponse {
    return {
      LastInsertId: response?.insertId || response?.lastID || 1,
      RowsAffected: response?.changes || response?.affectedRows || 1,
      // Part of the DbServerResponse contract since I3; this fake reports no RETURNING rows.
      Returning: [] as any[],
    };
  }

  /** This fake dialect keys one inserted row by its `LastInsertId`, when the key is one auto-increment column. */
  public insertedKeys(response: unknown, insert: InsertQueryBuilder): Array<Record<string, unknown>> | undefined {
    const descriptor = insert.Model === undefined ? null : extractModelDescriptor(insert.Model);
    const pk = descriptor ? pkColumns(descriptor) : [];
    const autoIncrement = pk.length === 1 && descriptor?.Columns.find((c) => c.Name === pk[0])?.AutoIncrement === true;
    return autoIncrement && insert.Values.length === 1 ? [{ [pk[0]]: this.read(response).LastInsertId }] : undefined;
  }
}

/** A FakeSqliteDriver whose database holds only `Tables`; tableInfo() answers null for any other table, as every real driver does. */
export class TableSetDriver extends FakeSqliteDriver {
  public static readonly Tables = new Set<string>();

  public async tableInfo(table: string): Promise<IColumnDescriptor[]> {
    // a table seeded in TEST_TABLE_INFO, eg. the migration tracking table in its current shape, answers its columns
    if (TEST_TABLE_INFO[table]) return TEST_TABLE_INFO[table];
    // the abstract signature does not declare the null a missing table answers
    return TableSetDriver.Tables.has(table) ? [] : (null as unknown as IColumnDescriptor[]);
  }
}
