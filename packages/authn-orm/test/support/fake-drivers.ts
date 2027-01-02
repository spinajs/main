/** MySQL and MSSQL drivers that record the SQL they are given instead of running it: no server needed. */
import { NewInstance } from '@spinajs/di';
import { CatalogReader } from '@spinajs/orm';
import type { IColumnDescriptor, OrmDriver, QueryContext } from '@spinajs/orm';
import { MsSqlOrmDriver } from '@spinajs/orm-mssql';
import { MySqlOrmDriver } from '@spinajs/orm-mysql';

export interface Executed {
  stmt: string;
  params: unknown[];
  context: QueryContext;
}

export type Respond = (stmt: string, context: QueryContext) => unknown;

export interface Recording {
  executed: Executed[];
  respond: Respond;
}

/** The columns a recording driver reports per table. Register an instance before the Orm resolves. */
export class DescribedTables extends Map<string, IColumnDescriptor[]> {}

@NewInstance()
class DescribedCatalog extends CatalogReader {
  public tableInfo(name: string): Promise<IColumnDescriptor[]> {
    return Promise.resolve(this.driver.Container.resolve(DescribedTables).get(name)!);
  }
}

export class FakeMySql extends MySqlOrmDriver implements Recording {
  public executed: Executed[] = [];
  public respond: Respond = () => [];

  public async executeOnDb(stmt: string, params: unknown[], context: QueryContext): Promise<any> {
    this.executed.push({ stmt, params, context });
    return this.respond(stmt, context);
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

  public resolve(): void {
    super.resolve();
    this.Container.register(DescribedCatalog).as(CatalogReader);
  }
}

export class FakeMsSql extends MsSqlOrmDriver implements Recording {
  public executed: Executed[] = [];
  public respond: Respond = () => [];

  public async executeOnDb(stmt: string, params: unknown[], context: QueryContext): Promise<any> {
    this.executed.push({ stmt, params, context });
    return this.respond(stmt, context);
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

  public resolve(): void {
    super.resolve();
    this.Container.register(DescribedCatalog).as(CatalogReader);
  }
}

export const sql = (e: Executed): string => e.stmt.replace(/\s+/g, ' ').trim();
